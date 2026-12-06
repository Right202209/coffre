/**
 * SFTP over the user's OpenSSH transport; JSON in/out, never a shell command.
 *
 * Implements the SFTP v3 wire protocol directly in Node.js (zero third-party
 * dependencies) over `ssh -s ... sftp` pipes so OpenSSH handles ~/.ssh/config,
 * ProxyJump, agents, encrypted keys, host verification, and optional
 * interactive authentication.
 */

import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SSH_FXP_INIT = 1;
const SSH_FXP_VERSION = 2;
const SSH_FXP_OPEN = 3;
const SSH_FXP_CLOSE = 4;
const SSH_FXP_READ = 5;
const SSH_FXP_WRITE = 6;
const SSH_FXP_LSTAT = 7;
const SSH_FXP_OPENDIR = 11;
const SSH_FXP_READDIR = 12;
const SSH_FXP_REMOVE = 13;
const SSH_FXP_MKDIR = 14;
const SSH_FXP_REALPATH = 16;
const SSH_FXP_STAT = 17;
const SSH_FXP_RENAME = 18;
const SSH_FXP_STATUS = 101;
const SSH_FXP_HANDLE = 102;
const SSH_FXP_DATA = 103;
const SSH_FXP_NAME = 104;
const SSH_FXP_ATTRS = 105;

const SSH_FXF_READ = 0x00000001;
const SSH_FXF_WRITE = 0x00000002;
const SSH_FXF_CREAT = 0x00000008;
const SSH_FXF_EXCL = 0x00000020;

const SSH_FX_OK = 0;
const SSH_FX_EOF = 1;
const SSH_FX_NO_SUCH_FILE = 2;
const SSH_FX_PERMISSION_DENIED = 3;

const ATTR_SIZE = 0x00000001;
const ATTR_UIDGID = 0x00000002;
const ATTR_PERMISSIONS = 0x00000004;
const ATTR_ACMODTIME = 0x00000008;
const ATTR_EXTENDED = 0x80000000;

const S_IFMT = 0o170000;
const S_IFIFO = 0o010000;
const S_IFCHR = 0o020000;
const S_IFDIR = 0o040000;
const S_IFBLK = 0o060000;
const S_IFREG = 0o100000;
const S_IFLNK = 0o120000;
const S_IFSOCK = 0o140000;

const IO_TIMEOUT_MS = 20_000;
const WRITE_SLICE_BYTES = 32 * 1024;
const TRANSFER_BATCH_BYTES = 128 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;
const MAX_DIR_ENTRIES = 10_000;

export class Cancelled extends Error {
  constructor(message) {
    super(message);
    this.name = "Cancelled";
  }
}

function expandUser(value, platform = process.platform) {
  if (!value) return value;
  if (value === "~") return os.homedir();
  if (value.startsWith("~/") || (platform === "win32" && value.startsWith("~\\"))) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

function normalizeLocalPath(value, platform = process.platform) {
  const expanded = expandUser(value, platform);
  if (platform === "win32" && /^[A-Za-z]:$/.test(expanded)) {
    return `${expanded}\\`;
  }
  return expanded;
}

export function checkedConnection(value) {
  const input = value || {};
  const target = String(input.target ?? "").trim();
  if (!/^[A-Za-z0-9_@.:[\]%-]+$/.test(target) || target.startsWith("-")) {
    throw new Error("主机地址无效：请输入 SSH 别名或 user@host");
  }
  const user = String(input.user ?? "").trim();
  if (user && !/^[A-Za-z0-9_.-]+$/.test(user)) {
    throw new Error("SSH 用户名无效");
  }
  const port = String(input.port ?? "").trim();
  if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) {
    throw new Error("端口必须在 1–65535 之间");
  }
  const key = String(input.key ?? "").trim();
  if (key && (key.includes("\0") || key.includes("\n"))) {
    throw new Error("密钥路径无效");
  }
  return { target, user, port, key };
}

export function privateDir(dirPath, platform = process.platform) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dirPath);
  if (st.isSymbolicLink() || (platform !== "win32" && typeof process.getuid === "function" && st.uid !== process.getuid())) {
    throw new Error("SFTP 状态目录不属于当前用户");
  }
  if (platform !== "win32") {
    fs.chmodSync(dirPath, 0o700);
  }
  return dirPath;
}

export function sshArgs(connection, state, interactive = false, platform = process.platform) {
  const c = checkedConnection(connection);
  const args = [
    "ssh", "-T",
    "-o", "ConnectTimeout=8",
    "-o", "ServerAliveInterval=5",
    "-o", "ServerAliveCountMax=2",
    "-o", `BatchMode=${interactive ? "no" : "yes"}`,
    "-o", `StrictHostKeyChecking=${interactive ? "ask" : "yes"}`,
  ];
  if (platform !== "win32") {
    // Short paths also work under OpenSSH's Unix socket length limit; Windows OpenSSH has no ControlMaster.
    const uid = typeof process.getuid === "function" ? process.getuid() : os.userInfo().username;
    const sockets = privateDir(path.join(os.tmpdir(), `herdr-sftp-${uid}`), platform);
    const sortedConn = { key: c.key, port: c.port, target: c.target, user: c.user };
    const identity = JSON.stringify([fs.realpathSync(state), sortedConn]);
    const control = path.join(sockets, crypto.createHash("sha256").update(identity).digest("hex").slice(0, 24));
    args.push("-o", `ControlPath=${control}`);
    if (interactive) {
      args.push("-o", "ControlMaster=auto", "-o", "ControlPersist=600");
    }
  }
  if (c.port) args.push("-p", c.port);
  if (c.user) args.push("-l", c.user);
  if (c.key) args.push("-i", expandUser(c.key, platform));
  if (!interactive) args.push("-s");
  args.push("--", c.target, interactive ? "true" : "sftp");
  return args;
}

export function validateName(name, { allowBackslash = true } = {}) {
  if (typeof name !== "string" || name === "" || name === "." || name === ".." || /[\/\0\r\n]/.test(name) || (!allowBackslash && name.includes("\\"))) {
    throw new Error("请输入有效的文件夹名称");
  }
  return name;
}

export function jobDir(state, jobId) {
  if (!/^[a-f0-9]{32}$/.test(jobId)) {
    throw new Error("无效的传输任务");
  }
  return path.join(state, "jobs", jobId);
}

function isDirMode(mode) {
  return (mode & S_IFMT) === S_IFDIR;
}

function isLinkMode(mode) {
  return (mode & S_IFMT) === S_IFLNK;
}

function isRegMode(mode) {
  return (mode & S_IFMT) === S_IFREG;
}

function formatMode(mode) {
  const typeMap = {
    [S_IFDIR]: "d",
    [S_IFLNK]: "l",
    [S_IFREG]: "-",
    [S_IFBLK]: "b",
    [S_IFCHR]: "c",
    [S_IFIFO]: "p",
    [S_IFSOCK]: "s",
  };
  const prefix = typeMap[mode & S_IFMT] ?? "?";
  const rwx = [
    [0o400, "r"], [0o200, "w"], [0o100, "x", 0o4000, "s", "S"],
    [0o040, "r"], [0o020, "w"], [0o010, "x", 0o2000, "s", "S"],
    [0o004, "r"], [0o002, "w"], [0o001, "x", 0o1000, "t", "T"],
  ];
  let out = prefix;
  for (const [bit, ch, specialBit, specialX, specialNoX] of rwx) {
    const hasBit = Boolean(mode & bit);
    if (specialBit && (mode & specialBit)) {
      out += hasBit ? specialX : specialNoX;
    } else {
      out += hasBit ? ch : "-";
    }
  }
  return out;
}

function entry(name, attrs) {
  const mode = attrs.mode || 0;
  return {
    name,
    directory: isDirMode(mode),
    link: isLinkMode(mode),
    regular: isRegMode(mode),
    size: attrs.size || 0,
    modified: attrs.mtime || 0,
    permissions: formatMode(mode),
  };
}

class PacketReader {
  constructor(buffer) {
    this.buffer = buffer;
    this.offset = 0;
  }

  remaining() {
    return this.buffer.length - this.offset;
  }

  uint8() {
    if (this.remaining() < 1) throw new Error("SFTP 数据包截断");
    const v = this.buffer.readUInt8(this.offset);
    this.offset += 1;
    return v;
  }

  uint32() {
    if (this.remaining() < 4) throw new Error("SFTP 数据包截断");
    const v = this.buffer.readUInt32BE(this.offset);
    this.offset += 4;
    return v;
  }

  uint64() {
    if (this.remaining() < 8) throw new Error("SFTP 数据包截断");
    const v = this.buffer.readBigUInt64BE(this.offset);
    this.offset += 8;
    return v;
  }

  bytes() {
    const len = this.uint32();
    if (this.remaining() < len) throw new Error("SFTP 数据包截断");
    const slice = this.buffer.subarray(this.offset, this.offset + len);
    this.offset += len;
    return slice;
  }

  string() {
    return this.bytes().toString("utf8");
  }

  attrs() {
    const flags = this.uint32();
    let size = 0;
    let uid = 0;
    let gid = 0;
    let mode = 0;
    let atime = 0;
    let mtime = 0;
    if (flags & ATTR_SIZE) size = Number(this.uint64());
    if (flags & ATTR_UIDGID) {
      uid = this.uint32();
      gid = this.uint32();
    }
    if (flags & ATTR_PERMISSIONS) mode = this.uint32();
    if (flags & ATTR_ACMODTIME) {
      atime = this.uint32();
      mtime = this.uint32();
    }
    if (flags & ATTR_EXTENDED) {
      const count = this.uint32();
      for (let i = 0; i < count; i++) {
        this.bytes();
        this.bytes();
      }
    }
    return { flags, size, uid, gid, mode, atime, mtime };
  }
}

function encodeString(value) {
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf8");
  const out = Buffer.allocUnsafe(4 + buf.length);
  out.writeUInt32BE(buf.length, 0);
  buf.copy(out, 4);
  return out;
}

function buildPacket(type, ...parts) {
  let bodyLen = 1;
  for (const p of parts) bodyLen += p.length;
  const out = Buffer.allocUnsafe(4 + bodyLen);
  out.writeUInt32BE(bodyLen, 0);
  out.writeUInt8(type, 4);
  let pos = 5;
  for (const p of parts) {
    p.copy(out, pos);
    pos += p.length;
  }
  return out;
}

function u32(value) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(value >>> 0, 0);
  return b;
}

function u64(value) {
  const b = Buffer.allocUnsafe(8);
  b.writeBigUInt64BE(BigInt(value), 0);
  return b;
}

function sftpError(code, msg) {
  const err = new Error(msg || `SFTP 错误 (${code})`);
  if (code === SSH_FX_NO_SUCH_FILE) err.code = "ENOENT";
  else if (code === SSH_FX_PERMISSION_DENIED) err.code = "EACCES";
  else err.code = `SFTP_${code}`;
  return err;
}

export class SftpClient {
  constructor(processHandle) {
    this.process = processHandle;
    this.nextId = 1;
    this.pending = new Map();
    this.versionWaiter = null;
    this.rxChunks = [];
    this.rxLength = 0;
    this.stderrChunks = [];
    this.stderrBytes = 0;
    this.stderrEnded = !processHandle.stderr;
    this.closed = false;
    this.fatalError = null;
    this.transportTimer = null;

    processHandle.stderr?.on("data", (chunk) => {
      if (this.stderrBytes < 4000) {
        const take = chunk.subarray(0, 4000 - this.stderrBytes);
        this.stderrChunks.push(take);
        this.stderrBytes += take.length;
      }
    });
    processHandle.stderr?.on("end", () => {
      this.stderrEnded = true;
      if (this.transportTimer) {
        clearTimeout(this.transportTimer);
        this.transportTimer = null;
        this.#failAll(this.#transportError());
      }
    });

    processHandle.stdout.on("data", (chunk) => this.#onData(chunk));
    processHandle.stdout.on("end", () => this.#onTransportClosed());
    processHandle.stdout.on("error", (err) => this.#failAll(this.#transportError(err)));
    processHandle.stdin.on("error", (err) => this.#failAll(this.#transportError(err)));
    processHandle.on("error", (err) => this.#failAll(this.#transportError(err)));
    processHandle.on("close", () => {
      this.stderrEnded = true;
      if (this.transportTimer) {
        clearTimeout(this.transportTimer);
        this.transportTimer = null;
      }
      this.#failAll(this.#transportError());
    });
  }

  #onTransportClosed() {
    if (this.fatalError || this.closed) return;
    if (this.stderrEnded) {
      this.#failAll(this.#transportError());
      return;
    }
    if (!this.transportTimer) {
      this.transportTimer = setTimeout(() => {
        this.transportTimer = null;
        this.#failAll(this.#transportError());
      }, 100);
    }
  }

  stderrText() {
    return Buffer.concat(this.stderrChunks).toString("utf8").trim();
  }

  #transportError(err) {
    if (this.fatalError) return this.fatalError;
    const detail = this.stderrText();
    return new Error(detail || err?.message || "SFTP 连接已断开");
  }

  #failAll(err) {
    if (this.fatalError) return;
    this.fatalError = err;
    if (this.versionWaiter) {
      const { reject, timer } = this.versionWaiter;
      this.versionWaiter = null;
      clearTimeout(timer);
      reject(err);
    }
    for (const entryItem of this.pending.values()) {
      clearTimeout(entryItem.timer);
      entryItem.reject(err);
    }
    this.pending.clear();
  }

  #onData(chunk) {
    this.rxChunks.push(chunk);
    this.rxLength += chunk.length;
    while (this.rxLength >= 4) {
      const merged = this.rxChunks.length === 1 ? this.rxChunks[0] : Buffer.concat(this.rxChunks);
      const packetLen = merged.readUInt32BE(0);
      if (packetLen < 1 || packetLen > 4 * 1024 * 1024) {
        this.#failAll(new Error("SFTP 协议数据包长度异常"));
        return;
      }
      if (merged.length < 4 + packetLen) {
        this.rxChunks = [merged];
        return;
      }
      const packet = merged.subarray(4, 4 + packetLen);
      const rest = merged.subarray(4 + packetLen);
      this.rxChunks = rest.length ? [rest] : [];
      this.rxLength = rest.length;
      this.#dispatchPacket(packet);
    }
  }

  #dispatchPacket(packet) {
    const reader = new PacketReader(packet);
    const type = reader.uint8();
    if (type === SSH_FXP_VERSION) {
      const version = reader.uint32();
      if (this.versionWaiter) {
        const { resolve, timer } = this.versionWaiter;
        this.versionWaiter = null;
        clearTimeout(timer);
        resolve(version);
      }
      return;
    }
    const id = reader.uint32();
    const waiter = this.pending.get(id);
    if (!waiter) return;
    this.pending.delete(id);
    clearTimeout(waiter.timer);
    waiter.resolve({ type, reader });
  }

  #writePacket(packet) {
    if (this.fatalError) throw this.fatalError;
    if (this.closed) throw new Error("SFTP 连接已关闭");
    this.process.stdin.write(packet);
  }

  async init() {
    const versionPromise = new Promise((resolve, reject) => {
      if (this.fatalError) { reject(this.fatalError); return; }
      const timer = setTimeout(() => {
        this.versionWaiter = null;
        reject(new Error("SFTP 服务器响应超时"));
      }, IO_TIMEOUT_MS);
      this.versionWaiter = { resolve, reject, timer };
    });
    this.#writePacket(buildPacket(SSH_FXP_INIT, u32(3)));
    await versionPromise;
  }

  #request(type, ...parts) {
    return new Promise((resolve, reject) => {
      if (this.fatalError) { reject(this.fatalError); return; }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("SFTP 服务器响应超时"));
      }, IO_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.#writePacket(buildPacket(type, u32(id), ...parts));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  #expectStatus(reply, allowEof = false) {
    if (reply.type !== SSH_FXP_STATUS) {
      throw new Error(`SFTP 协议响应异常 (${reply.type})`);
    }
    const code = reply.reader.uint32();
    const msg = reply.reader.remaining() > 0 ? reply.reader.string() : "";
    if (code === SSH_FX_OK) return false;
    if (allowEof && code === SSH_FX_EOF) return true;
    throw sftpError(code, msg);
  }

  async realpath(targetPath) {
    const reply = await this.#request(SSH_FXP_REALPATH, encodeString(targetPath));
    if (reply.type === SSH_FXP_STATUS) {
      this.#expectStatus(reply);
    }
    if (reply.type !== SSH_FXP_NAME) throw new Error(`SFTP 协议响应异常 (${reply.type})`);
    const count = reply.reader.uint32();
    if (count < 1) throw new Error("SFTP realpath 未返回路径");
    return reply.reader.string();
  }

  async stat(targetPath) {
    const reply = await this.#request(SSH_FXP_STAT, encodeString(targetPath));
    if (reply.type === SSH_FXP_STATUS) this.#expectStatus(reply);
    if (reply.type !== SSH_FXP_ATTRS) throw new Error(`SFTP 协议响应异常 (${reply.type})`);
    return reply.reader.attrs();
  }

  async lstat(targetPath) {
    const reply = await this.#request(SSH_FXP_LSTAT, encodeString(targetPath));
    if (reply.type === SSH_FXP_STATUS) this.#expectStatus(reply);
    if (reply.type !== SSH_FXP_ATTRS) throw new Error(`SFTP 协议响应异常 (${reply.type})`);
    return reply.reader.attrs();
  }

  async mkdir(targetPath) {
    const reply = await this.#request(SSH_FXP_MKDIR, encodeString(targetPath), u32(0));
    this.#expectStatus(reply);
  }

  async opendir(targetPath) {
    const reply = await this.#request(SSH_FXP_OPENDIR, encodeString(targetPath));
    if (reply.type === SSH_FXP_STATUS) this.#expectStatus(reply);
    if (reply.type !== SSH_FXP_HANDLE) throw new Error(`SFTP 协议响应异常 (${reply.type})`);
    return reply.reader.bytes();
  }

  async readdirOnce(handle) {
    const reply = await this.#request(SSH_FXP_READDIR, encodeString(handle));
    if (reply.type === SSH_FXP_STATUS) {
      if (this.#expectStatus(reply, true)) return null;
      return [];
    }
    if (reply.type !== SSH_FXP_NAME) throw new Error(`SFTP 协议响应异常 (${reply.type})`);
    const count = reply.reader.uint32();
    const items = [];
    for (let i = 0; i < count; i++) {
      const name = reply.reader.string();
      reply.reader.bytes(); // longname
      const attrs = reply.reader.attrs();
      items.push({ name, attrs });
    }
    return items;
  }

  async open(targetPath, pflags) {
    const reply = await this.#request(SSH_FXP_OPEN, encodeString(targetPath), u32(pflags), u32(0));
    if (reply.type === SSH_FXP_STATUS) this.#expectStatus(reply);
    if (reply.type !== SSH_FXP_HANDLE) throw new Error(`SFTP 协议响应异常 (${reply.type})`);
    return reply.reader.bytes();
  }

  async read(handle, offset, length) {
    const reply = await this.#request(SSH_FXP_READ, encodeString(handle), u64(offset), u32(length));
    if (reply.type === SSH_FXP_STATUS) {
      if (this.#expectStatus(reply, true)) return null;
      return Buffer.alloc(0);
    }
    if (reply.type !== SSH_FXP_DATA) throw new Error(`SFTP 协议响应异常 (${reply.type})`);
    return reply.reader.bytes();
  }

  async write(handle, offset, data) {
    const reply = await this.#request(SSH_FXP_WRITE, encodeString(handle), u64(offset), encodeString(data));
    this.#expectStatus(reply);
  }

  async remove(targetPath) {
    const reply = await this.#request(SSH_FXP_REMOVE, encodeString(targetPath));
    this.#expectStatus(reply);
  }

  async rename(oldPath, newPath) {
    // SFTP v3 SSH_FXP_RENAME refuses existing destinations (never use posix-rename).
    const reply = await this.#request(SSH_FXP_RENAME, encodeString(oldPath), encodeString(newPath));
    this.#expectStatus(reply);
  }

  async closeHandle(handle) {
    const reply = await this.#request(SSH_FXP_CLOSE, encodeString(handle));
    this.#expectStatus(reply);
  }

  async close() {
    this.closed = true;
    if (this.transportTimer) {
      clearTimeout(this.transportTimer);
      this.transportTimer = null;
    }
    try {
      this.process.stdin?.end();
    } catch {}
    this.#failAll(new Error("SFTP 连接已关闭"));
  }
}

export async function withSftpConnection(argv, fn) {
  const isWin = process.platform === "win32";
  const proc = spawn(argv[0], argv.slice(1), {
    stdio: ["pipe", "pipe", "pipe"],
    detached: !isWin,
    windowsHide: true,
  });
  const terminate = (signal) => {
    try {
      if (isWin) proc.kill(signal);
      else process.kill(-proc.pid, signal);
    } catch {}
  };
  const client = new SftpClient(proc);
  try {
    await client.init();
    return await fn(client);
  } finally {
    await client.close();
    if (proc.exitCode === null && proc.signalCode === null) {
      await new Promise((resolve) => {
        let killTimer = null;
        const termTimer = setTimeout(() => {
          terminate("SIGTERM");
          killTimer = setTimeout(() => {
            terminate("SIGKILL");
            resolve();
          }, 2000);
        }, 200);
        proc.once("close", () => {
          clearTimeout(termTimer);
          if (killTimer) clearTimeout(killTimer);
          resolve();
        });
      });
    }
    proc.stdout?.destroy();
    proc.stderr?.destroy();
    proc.stdin?.destroy();
  }
}

async function remotePath(client, rawPath) {
  let target = rawPath || ".";
  if (target === "~") {
    target = ".";
  } else if (target.startsWith("~/")) {
    const base = await client.realpath(".");
    target = path.posix.join(base, target.slice(2));
  }
  return client.realpath(target);
}

export async function listFiles(request, client = null) {
  let resolvedPath = request.path || (client ? "." : "~");
  const rows = [];
  if (client) {
    resolvedPath = await remotePath(client, resolvedPath);
    const handle = await client.opendir(resolvedPath);
    try {
      let eof = false;
      while (!eof) {
        const batch = await Promise.all([
          client.readdirOnce(handle),
          client.readdirOnce(handle),
          client.readdirOnce(handle),
          client.readdirOnce(handle),
        ]);
        for (const items of batch) {
          if (items === null) {
            eof = true;
            continue;
          }
          for (const item of items) {
            if (item.name === "." || item.name === "..") continue;
            if (item.name.includes("/") || item.name.includes("\0")) {
              throw new Error("服务器返回了无效的文件名");
            }
            rows.push(entry(item.name, item.attrs));
            if (rows.length > MAX_DIR_ENTRIES) {
              throw new Error("目录超过 10,000 项，请输入更具体的路径");
            }
          }
        }
      }
    } finally {
      await client.closeHandle(handle).catch(() => {});
    }
    // Drain all pipelined READDIR replies before issuing STAT for symlinks.
    for (const item of rows) {
      if (item.link) {
        try {
          const st = await client.stat(path.posix.join(resolvedPath, item.name));
          item.directory = isDirMode(st.mode);
        } catch {}
      }
    }
  } else {
    resolvedPath = fs.realpathSync(normalizeLocalPath(resolvedPath));
    const names = fs.readdirSync(resolvedPath);
    for (const name of names) {
      const fullPath = path.join(resolvedPath, name);
      let st;
      try {
        st = fs.lstatSync(fullPath);
      } catch (err) {
        if (err.code === "ENOENT") continue;
        throw err;
      }
      const item = entry(name, {
        mode: st.mode,
        size: st.size,
        mtime: st.mtimeMs / 1000,
      });
      if (item.link) {
        try {
          item.directory = fs.statSync(fullPath).isDirectory();
        } catch {
          item.directory = false;
        }
      }
      rows.push(item);
      if (rows.length > MAX_DIR_ENTRIES) {
        throw new Error("目录超过 10,000 项，请输入更具体的路径");
      }
    }
  }
  rows.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  return { path: resolvedPath, entries: rows };
}

export async function perform(request, client = null) {
  if (request.op === "list") {
    return listFiles(request, client);
  }
  if (request.op === "mkdir") {
    const name = validateName(request.name, { allowBackslash: Boolean(client) || process.platform !== "win32" });
    if (client) {
      const dir = await remotePath(client, request.path);
      await client.mkdir(path.posix.join(dir, name));
    } else {
      fs.mkdirSync(path.join(normalizeLocalPath(request.path), name));
    }
    return { created: name };
  }
  throw new Error("未知操作");
}

function atomicJson(filePath, data) {
  const temp = `${filePath}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temp, filePath);
}

function touch(filePath) {
  const now = new Date();
  try {
    fs.utimesSync(filePath, now, now);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    const fd = fs.openSync(filePath, "a", 0o600);
    fs.closeSync(fd);
  }
}

export class Progress {
  constructor(folder) {
    this.folder = folder;
    this.started = Date.now();
    this.updated = 0;
    this.bytes = 0;
    this.total = 0;
  }

  check() {
    if (fs.existsSync(path.join(this.folder, "cancel"))) {
      throw new Cancelled("传输已取消");
    }
    const lease = fs.statSync(path.join(this.folder, "lease"));
    if (Date.now() - lease.mtimeMs > 45_000) {
      throw new Cancelled("面板已关闭，传输已取消");
    }
    if (Date.now() - this.started > 3_600_000) {
      throw new Error("传输超过一小时，请使用命令行继续");
    }
  }

  report(count, total) {
    this.bytes = count;
    this.total = total;
    this.check();
    if (Date.now() - this.updated > 250) {
      this.updated = Date.now();
      atomicJson(path.join(this.folder, "status.json"), { state: "running", bytes: count, total });
    }
  }
}

function existsError() {
  const err = new Error("目标已存在，请更改文件名后重试");
  err.code = "EEXIST";
  return err;
}

export async function transfer(request, client, progress, token) {
  const { source, destination } = request;
  const upload = request.op === "upload";
  const temporary = `${destination}.herdr-sftp-${token}.part`;
  let published = false;
  let created = false;

  try {
    if (upload) {
      // Never follow a local symlink (including on Windows where O_NOFOLLOW is absent) or block on a FIFO.
      const sourceStat = fs.lstatSync(source);
      if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
        throw new Error("仅支持传输普通文件；请先进入文件夹");
      }
      const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
      const localFd = fs.openSync(source, flags);
      let count = 0;
      let total = 0;
      try {
        const info = fs.fstatSync(localFd, { bigint: true });
        if (!info.isFile()) {
          throw new Error("仅支持传输普通文件；请先进入文件夹");
        }
        let remoteExists = false;
        try {
          await client.lstat(destination);
          remoteExists = true;
        } catch (err) {
          if (err.code !== "ENOENT") throw err;
        }
        if (remoteExists) throw existsError();

        total = Number(info.size);
        const remoteHandle = await client.open(temporary, SSH_FXF_WRITE | SSH_FXF_CREAT | SSH_FXF_EXCL);
        created = true;
        const buf = Buffer.allocUnsafe(TRANSFER_BATCH_BYTES);
        try {
          progress.report(count, total);
          while (true) {
            const bytesRead = fs.readSync(localFd, buf, 0, TRANSFER_BATCH_BYTES, null);
            if (bytesRead === 0) break;
            progress.check();
            const writes = [];
            for (let pos = 0; pos < bytesRead; pos += WRITE_SLICE_BYTES) {
              const slice = buf.subarray(pos, Math.min(pos + WRITE_SLICE_BYTES, bytesRead));
              writes.push(client.write(remoteHandle, count + pos, slice));
            }
            await Promise.all(writes);
            count += bytesRead;
            progress.report(count, total);
          }
        } finally {
          await client.closeHandle(remoteHandle).catch(() => {});
        }
        const current = fs.fstatSync(localFd, { bigint: true });
        if (count !== total || current.mtimeNs !== info.mtimeNs) {
          throw new Error("源文件在传输中发生变化，请重试");
        }
      } finally {
        fs.closeSync(localFd);
      }
      progress.check();
      await client.rename(temporary, destination);
      published = true;
      return { bytes: count, total, destination };
    } else {
      const info = await client.lstat(source);
      if (!isRegMode(info.mode)) {
        throw new Error("仅支持传输普通文件；请先进入文件夹");
      }
      if (fs.lstatSync(destination, { throwIfNoEntry: false })) {
        throw existsError();
      }
      const total = info.size;
      const localFd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
      created = true;
      let count = 0;
      try {
        const remoteHandle = await client.open(source, SSH_FXF_READ);
        try {
          progress.report(count, total);
          while (true) {
            const data = await client.read(remoteHandle, count, READ_CHUNK_BYTES);
            if (data === null || data.length === 0) break;
            progress.check();
            let written = 0;
            while (written < data.length) {
              written += fs.writeSync(localFd, data, written, data.length - written);
            }
            count += data.length;
            progress.report(count, total);
          }
        } finally {
          await client.closeHandle(remoteHandle).catch(() => {});
        }
        fs.fsyncSync(localFd);
      } finally {
        fs.closeSync(localFd);
      }
      const current = await client.lstat(source);
      if (count !== total || info.mtime !== current.mtime || info.size !== current.size) {
        throw new Error("源文件在传输中发生变化，请重试");
      }
      progress.check();
      try {
        fs.linkSync(temporary, destination); // Exclusive publication on the same filesystem.
      } catch (err) {
        if (err.code === "EPERM" || err.code === "ENOTSUP" || err.code === "EXDEV") {
          // Filesystems without hard-link support (e.g. exFAT/FAT32 on Windows) use COPYFILE_EXCL.
          if (fs.lstatSync(destination, { throwIfNoEntry: false })) throw existsError();
          fs.copyFileSync(temporary, destination, fs.constants.COPYFILE_EXCL);
        } else {
          throw err;
        }
      }
      published = true;
      return { bytes: count, total, destination };
    }
  } finally {
    if (created && (!upload || !published)) {
      try {
        if (upload) await client.remove(temporary);
        else fs.unlinkSync(temporary);
      } catch (err) {
        if (err.code !== "ENOENT") {
          throw new Error(`临时文件清理失败，请检查 ${temporary}: ${err.message}`, { cause: err });
        }
      }
    }
  }
}

export async function worker(state, jobId) {
  process.umask(0o077);
  const folder = jobDir(state, jobId);
  const progress = new Progress(folder);
  let result;
  try {
    const request = JSON.parse(fs.readFileSync(path.join(folder, "request.json"), "utf8"));
    progress.check();
    const data = await withSftpConnection(sshArgs(request.connection, state), (client) => transfer(request, client, progress, jobId));
    result = { ...data, state: "done" };
  } catch (err) {
    if (err instanceof Cancelled) {
      result = { state: "cancelled", error: err.message };
    } else {
      result = { state: "error", error: String(err?.message || err).slice(0, 2000) };
    }
  }
  if (result.bytes === undefined) result.bytes = progress.bytes;
  if (result.total === undefined) result.total = progress.total;
  atomicJson(path.join(folder, "status.json"), result);
  try { fs.unlinkSync(path.join(folder, "request.json")); } catch {}
}

export async function dispatch(state, request) {
  privateDir(state);
  const op = request.op;
  if (op === "auth") {
    return { argv: sshArgs(request.connection, state, true) };
  }
  if (op === "start") {
    const task = request.task;
    if (!["upload", "download"].includes(task?.op)) {
      throw new Error("无效的传输类型");
    }
    checkedConnection(task.connection);
    const jobId = crypto.randomBytes(16).toString("hex");
    const folder = privateDir(jobDir(state, jobId));
    touch(path.join(folder, "lease"));
    atomicJson(path.join(folder, "request.json"), task);
    atomicJson(path.join(folder, "status.json"), { state: "running", bytes: 0, total: 0 });
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--worker", String(state), jobId], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    return { id: jobId };
  }
  if (op === "status" || op === "cancel") {
    const folder = jobDir(state, request.id);
    if (op === "cancel") {
      touch(path.join(folder, "cancel"));
    }
    touch(path.join(folder, "lease"));
    return JSON.parse(fs.readFileSync(path.join(folder, "status.json"), "utf8"));
  }
  if (request.connection) {
    return withSftpConnection(sshArgs(request.connection, state), (client) => perform(request, client));
  }
  return perform(request);
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  process.umask(0o077);
  if (process.argv[2] === "--worker") {
    worker(process.argv[3], process.argv[4]).catch(() => process.exit(1));
  } else {
    // Leave room for transport cleanup before Herdr's 30-second exec limit.
    const timeout = setTimeout(() => {
      process.stdout.write(JSON.stringify({ ok: false, error: "操作超时，请重试或输入更具体的目录" }) + "\n");
      process.exit(1);
    }, 24_000);
    timeout.unref();

    dispatch(process.argv[2], JSON.parse(process.argv[3]))
      .then((result) => {
        clearTimeout(timeout);
        process.stdout.write(JSON.stringify({ ok: true, ...result }) + "\n");
      })
      .catch((err) => {
        clearTimeout(timeout);
        process.stdout.write(JSON.stringify({ ok: false, error: String(err?.message || err).slice(0, 2000) }) + "\n");
        process.exit(1);
      });
  }
}
