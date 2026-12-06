export const CONNECTIONS_KEY = "sftp.connections.v1";

export function connectionFrom(values) {
  const target = values.target.trim();
  const user = values.user.trim();
  const port = values.port.trim();
  if (!/^[A-Za-z0-9_@.:[\]%-]+$/.test(target) || target.startsWith("-"))
    throw new Error("请输入 SSH 别名、主机地址或 user@host");
  if (user && !/^[A-Za-z0-9_.-]+$/.test(user)) throw new Error("SSH 用户名无效");
  if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535))
    throw new Error("端口必须在 1–65535 之间");
  return { name: values.name.trim() || target, target, user, port, key: values.key.trim(), path: values.path.trim() || "." };
}

export function machineConnections(machines) {
  return machines.filter(m => !m.temporary && m.target).map(m => ({
    id: `machine:${m.name}`, name: m.name, target: m.target,
    state: m.state, source: "machine", path: ".", user: "", port: "", key: "",
  }));
}

function windowsInfo(path) {
  const drive = /^([A-Za-z]:)([\\/]|$)/.exec(path);
  if (drive) {
    const sep = drive[2] || (path.includes("\\") ? "\\" : "/");
    return { root: `${drive[1]}${sep}`, sep };
  }
  const unc = /^(\\\\[^\\/]+\\[^\\/]+|\/\/[^\\/]+\/[^\\/]+)(?:[\\/]|$)/.exec(path);
  if (unc) {
    const sep = unc[1].startsWith("\\\\") ? "\\" : "/";
    return { root: `${unc[1]}${sep}`, sep };
  }
  return null;
}

export function joinPath(parent, name) {
  const win = windowsInfo(parent);
  if (win) {
    if (parent.length <= win.root.length && (parent === win.root || `${parent}${win.sep}` === win.root)) {
      return `${win.root}${name}`;
    }
    return `${parent.replace(/[\\/]+$/, "")}${win.sep}${name}`;
  }
  return `${parent === "/" ? "" : parent.replace(/\/$/, "")}/${name}`;
}

export function parentPath(path) {
  const win = windowsInfo(path);
  if (win) {
    const trimmed = path.length > win.root.length ? path.replace(/[\\/]+$/, "") : win.root;
    if (trimmed.length <= win.root.length) return win.root;
    const sepIndex = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
    return sepIndex < win.root.length ? win.root : trimmed.slice(0, sepIndex);
  }
  return path.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/";
}

export function visibleEntries(entries, filter, hidden, sort = "name", descending = false) {
  const query = filter.toLocaleLowerCase();
  return entries.filter(e => (hidden || !e.name.startsWith(".")) && e.name.toLocaleLowerCase().includes(query))
    .sort((a, b) => Number(b.directory) - Number(a.directory) ||
      (descending ? -1 : 1) * (sort === "name" ? a.name.localeCompare(b.name) : a[sort] - b[sort]) || a.name.localeCompare(b.name));
}

export function sizeLabel(size) {
  if (size < 1024) return `${size} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = size / 1024, index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[index]}`;
}

export function makeTransfer(side, file, localPath, remotePath, connection) {
  if (!file.regular || file.link) throw new Error("请选择普通文件；双击文件夹进入");
  if (!connection || !localPath || !remotePath) throw new Error("请先连接远程机器并打开目标文件夹");
  return {
    op: side === "local" ? "upload" : "download",
    source: joinPath(side === "local" ? localPath : remotePath, file.name),
    destination: joinPath(side === "local" ? remotePath : localPath, file.name),
    connection: { ...connection },
  };
}

export function authCommand(argv, platform, wsl = false) {
  if (platform === "windows" && !wsl) {
    // Run OpenSSH directly without cmd/PowerShell string quoting; wait for Enter before closing.
    const script = 'const { spawnSync } = require("node:child_process"); const [cmd, ...args] = process.argv.slice(1); const res = spawnSync(cmd, args, { stdio: "inherit" }); console.log("\\nSSH finished (" + (res.status ?? 1) + "). Close this window and reconnect in SFTP."); process.stdin.resume(); process.stdin.once("data", () => process.exit(0));';
    return ["node", "-e", script, ...argv];
  }
  const script = '"$@"; result=$?; printf "\\nSSH finished (%s). Close this window and reconnect in SFTP.\\n" "$result"; read -r answer';
  return ["sh", "-c", script, "sftp-auth", ...argv];
}
