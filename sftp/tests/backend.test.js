/** Exercise the actual SFTP protocol against OpenSSH's local sftp-server. */

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  Cancelled,
  Progress,
  checkedConnection,
  jobDir,
  listFiles,
  perform,
  privateDir,
  sshArgs,
  transfer,
  validateName,
  withSftpConnection,
} from "../mods/sftp/backend.mjs";

const SERVER = [
  "/usr/lib/ssh/sftp-server",
  "/usr/lib/openssh/sftp-server",
  "/usr/libexec/sftp-server",
].find((p) => fs.existsSync(p)) ?? null;

class TestProgress {
  constructor(cancel = false) {
    this.count = 0;
    this.cancel = cancel;
  }

  check() {
    if (this.cancel && this.count) {
      throw new Cancelled("cancelled");
    }
  }

  report(count, _total) {
    this.count = count;
    this.check();
  }
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "herdr-sftp-test-"));
}

test("validation rejects options, shell fragments, and bad ports", () => {
  for (const target of ["-oProxyCommand=touch bad", "a;id", "$(id)", "host\nother", "a b", ""]) {
    assert.throws(() => checkedConnection({ target }), /主机地址无效/);
  }
  for (const port of ["0", "65536", "22oops"]) {
    assert.throws(() => checkedConnection({ target: "host", port }), /端口必须在/);
  }
});

test("ssh config is preserved and host trust is strict", () => {
  const state = makeTempDir();
  try {
    const args = sshArgs({ target: "ali", key: "/tmp/key with ' and spaces" }, state);
    assert.ok(args.includes("StrictHostKeyChecking=yes"));
    assert.ok(args.includes("BatchMode=yes"));
    assert.ok(args.includes("/tmp/key with ' and spaces"));
    assert.ok(!args.includes("-F"));
    assert.deepEqual(args.slice(-4), ["-s", "--", "ali", "sftp"]);

    const auth = sshArgs({ target: "ali" }, state, true);
    assert.ok(auth.includes("StrictHostKeyChecking=ask"));
    assert.ok(auth.includes("ControlPersist=600"));

    const winArgs = sshArgs({ target: "ali", port: "2222" }, state, false, "win32");
    assert.ok(!winArgs.some((a) => a.startsWith("ControlPath=") || a.startsWith("ControlMaster=") || a.startsWith("ControlPersist=")));
    assert.ok(winArgs.includes("StrictHostKeyChecking=yes"));
    assert.deepEqual(winArgs.slice(-6), ["-p", "2222", "-s", "--", "ali", "sftp"]);

    const winAuth = sshArgs({ target: "ali" }, state, true, "win32");
    assert.ok(!winAuth.some((a) => a.startsWith("ControlPath=") || a.startsWith("ControlMaster=") || a.startsWith("ControlPersist=")));
    assert.ok(winAuth.includes("StrictHostKeyChecking=ask"));
    assert.deepEqual(winAuth.slice(-3), ["--", "ali", "true"]);

    const winDir = privateDir(path.join(state, "win-state"), "win32");
    assert.ok(fs.existsSync(winDir));
  } finally {
    fs.rmSync(state, { recursive: true, force: true });
  }
});

test("job ids and directory names cannot escape", () => {
  assert.throws(() => jobDir("/tmp", "../../etc"));
  for (const name of ["..", ".", "", "a/b", "x\x00"]) {
    assert.throws(() => validateName(name));
  }
  assert.throws(() => validateName("sub\\dir", { allowBackslash: false }));
});

test("listing preserves unicode, spaces, symlinks, and hidden files", { skip: !SERVER && "OpenSSH sftp-server not available" }, async () => {
  const root = makeTempDir();
  try {
    await withSftpConnection([SERVER], async (client) => {
      fs.mkdirSync(path.join(root, "中文 (folder)"));
      fs.writeFileSync(path.join(root, "a' [name]\n.txt"), "hello", "utf8");
      fs.writeFileSync(path.join(root, ".hidden"), Buffer.from("x"));
      fs.symlinkSync(path.join(root, "中文 (folder)"), path.join(root, "link"));

      const result = await listFiles({ path: root }, client);
      const rows = Object.fromEntries(result.entries.map((row) => [row.name, row]));
      assert.equal(rows["a' [name]\n.txt"].size, 5);
      assert.equal(rows.link.directory, true);
      assert.equal(rows.link.link, true);
      assert.ok(".hidden" in rows);
      assert.equal(result.path, fs.realpathSync(root));

      const local = await listFiles({ path: root });
      assert.deepEqual(
        new Set(local.entries.map((e) => e.name)),
        new Set(Object.keys(rows)),
      );
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("mkdir and missing directory error handling", { skip: !SERVER && "OpenSSH sftp-server not available" }, async () => {
  const root = makeTempDir();
  try {
    await withSftpConnection([SERVER], async (client) => {
      await perform({ op: "mkdir", path: root, name: "中文 folder" }, client);
      assert.ok(fs.statSync(path.join(root, "中文 folder")).isDirectory());
      await assert.rejects(() => listFiles({ path: path.join(root, "missing") }, client));
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("binary round-trip and exclusive destinations", { skip: !SERVER && "OpenSSH sftp-server not available" }, async () => {
  const root = makeTempDir();
  try {
    await withSftpConnection([SERVER], async (client) => {
      const source = path.join(root, "source '中文.bin");
      const remote = path.join(root, "remote [file].bin");
      const destination = path.join(root, "downloaded.bin");
      const content = crypto.randomBytes(1024 * 1024 + 13);
      fs.writeFileSync(source, content);

      for (const [op, src, dst] of [["upload", source, remote], ["download", remote, destination]]) {
        const request = { op, source: src, destination: dst };
        const result = await transfer(request, client, new TestProgress(), "test-token");
        assert.equal(result.bytes, content.length);
        assert.deepEqual(fs.readFileSync(dst), content);
        await assert.rejects(() => transfer(request, client, new TestProgress(), "test-token"), { code: "EEXIST" });
        assert.deepEqual(fs.readFileSync(dst), content);
      }
      assert.equal(fs.readdirSync(root).filter((n) => n.endsWith(".part")).length, 0);
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("cancellation removes partial upload and download", { skip: !SERVER && "OpenSSH sftp-server not available" }, async () => {
  const root = makeTempDir();
  try {
    await withSftpConnection([SERVER], async (client) => {
      const source = path.join(root, "source");
      fs.writeFileSync(source, crypto.randomBytes(300_000));
      for (const op of ["upload", "download"]) {
        const destination = path.join(root, `cancelled-${op}`);
        await assert.rejects(
          () => transfer({ op, source, destination }, client, new TestProgress(true), "cancel-test"),
          Cancelled,
        );
        assert.equal(fs.existsSync(destination), false);
        assert.equal(fs.readdirSync(root).filter((n) => n.endsWith(".part")).length, 0);
      }
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("symlink sources and destinations are not followed", { skip: !SERVER && "OpenSSH sftp-server not available" }, async () => {
  const root = makeTempDir();
  try {
    await withSftpConnection([SERVER], async (client) => {
      const source = path.join(root, "source");
      fs.writeFileSync(source, "original", "utf8");
      const link = path.join(root, "link");
      fs.symlinkSync(source, link);

      for (const op of ["upload", "download"]) {
        await assert.rejects(
          () => transfer({ op, source: link, destination: path.join(root, "copy") }, client, new TestProgress(), "link-test"),
        );
        await assert.rejects(
          () => transfer({ op, source, destination: link }, client, new TestProgress(), "link-test"),
          { code: "EEXIST" },
        );
      }
      assert.equal(fs.readFileSync(source, "utf8"), "original");
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("destination created during transfer is preserved", { skip: !SERVER && "OpenSSH sftp-server not available" }, async () => {
  const root = makeTempDir();
  try {
    await withSftpConnection([SERVER], async (client) => {
      const source = path.join(root, "source");
      fs.writeFileSync(source, crypto.randomBytes(200_000));
      for (const op of ["upload", "download"]) {
        const destination = path.join(root, `race-${op}`);
        class RacingProgress extends TestProgress {
          report(count, total) {
            super.report(count, total);
            if (count && !fs.existsSync(destination)) {
              fs.writeFileSync(destination, "created by someone else", "utf8");
            }
          }
        }
        await assert.rejects(
          () => transfer({ op, source, destination }, client, new RacingProgress(), "race-test"),
        );
        assert.equal(fs.readFileSync(destination, "utf8"), "created by someone else");
        assert.equal(fs.readdirSync(root).filter((n) => n.endsWith(".part")).length, 0);
      }
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("lost UI lease cancels worker", () => {
  const root = makeTempDir();
  try {
    const folder = path.join(root, "job");
    fs.mkdirSync(folder);
    const lease = path.join(folder, "lease");
    fs.writeFileSync(lease, "");
    fs.utimesSync(lease, 1, 1);
    assert.throws(() => new Progress(folder).check(), Cancelled);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("upload rejects fifo without waiting for a writer", { skip: !SERVER && "OpenSSH sftp-server not available" }, async () => {
  const root = makeTempDir();
  try {
    await withSftpConnection([SERVER], async (client) => {
      const fifo = path.join(root, "pipe");
      execFileSync("mkfifo", [fifo]);
      await assert.rejects(
        () => transfer({ op: "upload", source: fifo, destination: path.join(root, "copy") }, client, new TestProgress(), "fifo-test"),
        /仅支持传输普通文件/,
      );
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("multi-packet readdir handles hundreds of entries via pipelined READDIR", { skip: !SERVER && "OpenSSH sftp-server not available" }, async () => {
  const root = makeTempDir();
  try {
    for (let i = 0; i < 300; i++) {
      fs.writeFileSync(path.join(root, `file-${String(i).padStart(4, "0")}.txt`), "");
    }
    await withSftpConnection([SERVER], async (client) => {
      const result = await listFiles({ path: root }, client);
      assert.equal(result.entries.length, 300);
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("CLI entrypoint executes local list, mkdir, auth, and reports errors as JSON", () => {
  const root = makeTempDir();
  const state = path.join(root, "state");
  const backendPath = fileURLToPath(new URL("../mods/sftp/backend.mjs", import.meta.url));
  const cli = (req) => JSON.parse(execFileSync(process.execPath, [backendPath, state, JSON.stringify(req)], { encoding: "utf8" }));
  try {
    const mk = cli({ op: "mkdir", path: root, name: "sub" });
    assert.equal(mk.ok, true);
    assert.equal(mk.created, "sub");

    const listed = cli({ op: "list", path: root });
    assert.equal(listed.ok, true);
    assert.deepEqual(listed.entries.map((e) => e.name), ["state", "sub"]);

    const auth = cli({ op: "auth", connection: { target: "ali" } });
    assert.equal(auth.ok, true);
    assert.ok(auth.argv.includes("StrictHostKeyChecking=ask"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
