#!/usr/bin/env node
/** Add one SFTP launcher above Settings in the active personal layout. */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const app = process.env.HERDR_APP_HOME
  || path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "herdr-app");
const status = JSON.parse(execFileSync("herdr-app", ["status"], { encoding: "utf8" }));
const name = status.layout;
if (["main", "terminals", "win98"].includes(name)) {
  console.error("Duplicate the shipped layout before adding a launcher; the mod can already open with mod.open.");
  process.exit(1);
}

const layoutPath = path.join(app, "layouts", `${name}.json`);
const original = fs.readFileSync(layoutPath, "utf8");
const layout = JSON.parse(original);

function insert(node) {
  const children = node.children || [];
  if (children.some((c) => c.id === "sftp-launcher")) return true;
  for (let index = 0; index < children.length; index++) {
    const child = children[index];
    if (child.id === "sidebar-footer") {
      children.splice(index, 0, {
        id: "sftp-launcher",
        type: "block",
        size: { px: 28 },
        content: { mod: "sftp", props: { launcher: true } },
      });
      return true;
    }
    if (insert(child)) return true;
  }
  return false;
}

if (!insert(layout)) {
  console.error("No sidebar-footer found. Add the launcher block to your layout manually.");
  process.exit(1);
}

const backup = path.join(app, "data", "sftp", `${name}.json.backup-${Date.now()}`);
fs.mkdirSync(path.dirname(backup), { recursive: true });
fs.writeFileSync(backup, original, "utf8");

const temporary = `${layoutPath}.sftp-tmp`;
fs.writeFileSync(temporary, JSON.stringify(layout, null, 2) + "\n", "utf8");
if (fs.readFileSync(layoutPath, "utf8") !== original) {
  fs.unlinkSync(temporary);
  console.error("Layout changed while installing; retry.");
  process.exit(1);
}
fs.renameSync(temporary, layoutPath);
console.log(`SFTP launcher added to ${name}. Backup: ${backup}`);
