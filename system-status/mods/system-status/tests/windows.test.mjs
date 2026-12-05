import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { collect } from "../collectors.js";
import { nativeWindows, powershell } from "../core-exec.js";
import { browsePath, listFiles, operateFile, parentPath, parseFilePacket } from "../files.js";
import { FileTree } from "../file-tree.js";

const hex = value => Buffer.from(value).toString("hex");
const packet = body => `HERDR_FILES_V1\n${body}\nEND\n`;
const response = stdout => ({ code: 0, stdout: JSON.stringify({ code: 0, stdout: Buffer.from(stdout).toString("base64") }) });
const missing = { code: 1, stdout: JSON.stringify({ error: { message: "cannot start sh: The system cannot find the file specified. (os error 2)" } }) };

test("Windows path navigation stays at a drive or share root and normalizes separators", () => {
  assert.equal(browsePath("D:\\数据\\folder", "C:/Users/", true), "D:/数据/folder");
  assert.equal(browsePath("\\Temp", "D:/Users", true), "D:/Temp");
  assert.equal(browsePath("..\\other", "D:/Users", true), "D:/Users/../other");
  assert.equal(browsePath("~/work", "D:/Users", true), "~/work");
  assert.equal(browsePath("\\\\host\\share\\dir", "D:/Users", true), "//host/share/dir");
  for (const root of ["C:/", "//host/share/"]) {
    assert.equal(parentPath(root + "top"), root);
    assert.equal(parentPath(root), root);
  }
  assert.equal(nativeWindows(null, { platform: "windows" }, {}), true);
  assert.equal(nativeWindows(null, { platform: "windows" }, { wsl: "Ubuntu" }), false);
  assert.equal(nativeWindows("other", { platform: "windows" }, {}), false);
});

test("Windows packets preserve Hidden attributes, keep reparse points read-only, and reject invalid names", () => {
  const folder = "//host/share/";
  const listing = packet(`PATH ${hex(folder)}\nENTRY f 0 1 0 ${hex("隐藏.txt")} 1\nENTRY f 0 2 0 ${hex(".visible")} 0\nENTRY l 0 - 0 ${hex("link")} 0\nLIMIT 0`);
  const tree = new FileTree();
  tree.reset(parseFilePacket(listing, true));
  assert.deepEqual(tree.rows(false).map(row => row.name), [".visible", "link"]);
  assert.equal(tree.rows(true).find(row => row.name === "隐藏.txt").path, folder + "隐藏.txt");
  assert.equal(tree.canMove(folder + "link", folder), false);
  assert.throws(() => parseFilePacket(packet(`PATH ${hex("C:/")}\nENTRY f 0 1 0 ${hex("a\\b")} 0\nLIMIT 0`), true));
  assert.throws(() => parseFilePacket(packet(`PATH ${hex("/tmp")}\nLIMIT 0`), true));
});

test("PowerShell receives literal UTF-16 parameters and stays on the configured remote machine", async () => {
  const calls = [];
  const path = "C:/中文😀 ' ;$(touch injected) [file]";
  const listing = await listFiles(async args => {
    calls.push(args);
    return calls.length === 1 ? missing : response(packet(`PATH ${hex(path)}\nLIMIT 0`));
  }, "windows-remote", path);
  assert.equal(listing.path, path);
  assert.deepEqual(calls.map(args => args.slice(4, 8)), [
    ["--on", "windows-remote", "--", "sh"],
    ["--on", "windows-remote", "--", "powershell.exe"],
  ]);
  const command = Buffer.from(calls[1].at(-1), "base64").toString("utf16le");
  const encoded = /FromBase64String\('([^']+)'\)/.exec(command)?.[1];
  assert.equal(Buffer.from(encoded, "base64").toString("utf16le"), path);
  assert.ok(!command.includes(path));
});

test("a failed Unix file operation is never retried through PowerShell", async () => {
  for (const error of [{ code: 2, stdout: "" }, { code: 0, timed_out: true, stdout: "" }]) {
    let calls = 0;
    await assert.rejects(operateFile(async () => {
      calls++;
      return { code: 0, stdout: JSON.stringify(error) };
    }, "remote", "mv", "/a", "/b", "/"));
    assert.equal(calls, 1);
  }
});

const metrics = {
  os: "Microsoft Windows 11", version: "10.0.26100", uptime: 60,
  totalKiB: 8192, availableKiB: 2048,
  cpu: [{ Name: "_Total", PercentProcessorTime: 30 }, { Name: "0", PercentProcessorTime: 30 }],
  disk: [{ DeviceID: "C:", FileSystem: "NTFS", Size: 5000, FreeSpace: 3000 }],
  pages: [{ AllocatedBaseSize: 256, CurrentUsage: 32 }],
  net0: [{ name: "以太网", rx: 100, tx: 100 }], net1: [{ name: "以太网", rx: 300, tx: 150 }],
  elapsed: 1000, processes: [{ Id: 2, ProcessName: "Explorer", WorkingSet64: 1024 }],
};
const metricPacket = `HERDR_STATUS_V1\nplatform ${hex("Windows")}\nwindows ${hex(JSON.stringify(metrics))}\nEND\n`;
test("overview parses Windows metrics and keeps the first rate sample empty", async () => {
  const calls = [];
  const read = async args => { calls.push(args); return response(metricPacket); };
  const first = await collect(read, null, true, () => 1000, true);
  const next = await collect(async args => {
    const program = args[args.indexOf("--") + 1];
    return program === "sh" ? missing : read(args);
  }, "windows-remote", false, () => 2000);
  assert.equal(first.cpu.percent, null);
  assert.equal(first.network, null);
  assert.equal(next.platform, "Windows");
  assert.equal(next.cpu.percent, 30);
  assert.equal(next.memory.percent, 75);
  assert.equal(next.memory.swapUsed, 32 * 1024 ** 2);
  assert.equal(next.disk.percent, 40);
  assert.equal(next.network.rx, 200);
  assert.equal(next.network.interfaces[0].name, "以太网");
  assert.equal(next.processes[0].name, "Explorer");
  assert.equal(next.load, null);
  assert.equal(next.partial, false);
  assert.equal(calls[0][5], "powershell.exe");
  assert.deepEqual(calls[1].slice(4, 8), ["--on", "windows-remote", "--", "powershell.exe"]);
});

const execute = promisify(execFile);
const windowsTest = process.platform === "win32" ? test : test.skip;

windowsTest("native Windows lists, copies and moves files and refuses overwrite", async t => {
  const directory = await mkdtemp(join(tmpdir(), "herdr-win-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const folder = join(directory, "src [字]");
  const name = "中文 ' literal.txt";
  const source = join(folder, name);
  await mkdir(folder);
  await writeFile(source, "test");
  const [program, ...args] = powershell(String.raw`[IO.File]::SetAttributes($values[0], [IO.FileAttributes]::Hidden)`, [source]);
  await execute(program, args);
  const hc = async argv => {
    const [program, ...args] = argv.slice(argv.indexOf("--") + 1);
    return response((await execute(program, args)).stdout);
  };
  const listing = await listFiles(hc, null, folder, true);
  assert.equal(listing.entries[0].name, name);
  assert.equal(listing.entries[0].hidden, true);
  const copy = await operateFile(hc, null, "cp", folder, "copy", directory, true);
  assert.equal(await readFile(join(copy, name), "utf8"), "test");
  await assert.rejects(operateFile(hc, null, "cp", source, copy, folder, true), { code: "destination-exists" });
  const renamed = await operateFile(hc, null, "mv", copy, "renamed", directory, true);
  assert.equal(await readFile(join(renamed, name), "utf8"), "test");
  const sample = await collect(hc, null, true, Date.now, true);
  assert.equal(sample.platform, "Windows");
  assert.ok(sample.memory.total > 0);
});
