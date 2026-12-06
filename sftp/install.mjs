#!/usr/bin/env node
/** Cross-platform installer for the SFTP mod (Linux, macOS, Windows). */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 15)) {
  console.error(`Node.js >= 22.15.0 is required (found ${process.versions.node}).`);
  process.exit(1);
}

const sourceDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = process.env.HERDR_APP_HOME
  || path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "herdr-app");
const modDir = path.join(appDir, "mods", "sftp");
const marker = path.join(modDir, ".herdr-sftp-owned");

if (fs.existsSync(modDir) && !fs.existsSync(marker)) {
  console.error(`Refusing to overwrite an existing sftp mod: ${modDir}`);
  process.exit(1);
}

fs.mkdirSync(modDir, { recursive: true });
fs.writeFileSync(marker, "", "utf8");

for (const legacy of [".venv", "backend.py", "__pycache__"]) {
  fs.rmSync(path.join(modDir, legacy), { recursive: true, force: true });
}

const runtimeDir = path.join(sourceDir, "mods", "sftp");
for (const name of fs.readdirSync(runtimeDir)) {
  if (name === "mod.json" || /\.(?:js|mjs|svg)$/.test(name)) {
    fs.copyFileSync(path.join(runtimeDir, name), path.join(modDir, name));
  }
}

execFileSync("herdr-app", ["check", modDir], { stdio: "inherit" });
console.log("Installed. Open with: herdr-app do mod.open --name sftp");
