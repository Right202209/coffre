import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { context, host } from "./native-stubs.mjs";

registerHooks({ resolve(specifier, ctx, next) {
  return ["gpui-kit", "gpui-base", "herdr"].includes(specifier)
    ? { url: new URL("./native-stubs.mjs", import.meta.url).href, shortCircuit: true } : next(specifier, ctx);
} });
const { default: SystemStatus } = await import("../main.js");

function setup(options = {}) {
  host.props = options; host.checking = true; host.runs = []; host.saved = {};
  host.spaces = []; host.layout = null;
  const cx = context(), handles = [];
  cx.focus_handle = () => {
    const handle = { focus() {}, release() { this.released = true; }, is_focused: () => false };
    handles.push(handle);
    return handle;
  };
  return { cx, handles };
}

test("legacy launchers select the shared system panel, close its container, and start no monitoring", async () => {
  const { cx, handles } = setup({ launcher: true });
  const system = { id: "monitor", type: "block", content: { mod: "system-status" } };
  const body = { id: "panel-body", type: "stack", active: "files", children: [
    { id: "files", type: "block", content: { mod: "files" } }, system,
  ] };
  const panel = { id: "panel", type: "column", hidden: false, size: { px: 517 }, children: [body] };
  host.layout = { id: "root", type: "row", children: [panel] };
  const view = new SystemStatus();
  view.init(null, cx);
  assert.equal(view.coordinator, undefined);
  assert.equal(view.files, undefined);
  assert.equal(cx.tasks.length, 0);
  view.launcher.toggle();
  assert.deepEqual(host.runs.splice(0), [
    { command: "layout.select", args: { stack: "panel-body", child: "monitor" } },
    { command: "layout.show", args: { id: "panel" } },
  ]);
  body.active = "monitor";
  view.launcher.toggle();
  assert.deepEqual(host.runs.splice(0), [{ command: "layout.hide", args: { id: "panel" } }]);
  panel.hidden = true;
  view.launcher.toggle();
  assert.deepEqual(host.runs.map(entry => entry.command), ["layout.select", "layout.show"]);
  assert.equal(panel.size.px, 517);
  await view.close();
  assert.ok(handles.every(handle => handle.released));
});

test("legacy standalone launchers still toggle their explicit target or open an overlay", async () => {
  const { cx } = setup({ launcher: true, node: "custom-panel" });
  host.layout = { id: "custom-panel", type: "block", hidden: true };
  const view = new SystemStatus();
  view.init(null, cx);
  view.launcher.toggle();
  assert.deepEqual(host.runs.splice(0), [{ command: "layout.toggle", args: { id: "custom-panel" } }]);
  host.layout = null;
  view.launcher.toggle();
  assert.deepEqual(host.runs, [{ command: "mod.open", args: { name: "system-status" } }]);
  await view.close();
});

test("normal system-status copies initialize the panel and release its resources", async () => {
  const { cx, handles } = setup({ node: "system-status", bare: true });
  const view = new SystemStatus();
  view.init(null, cx);
  assert.equal(view.launcher, undefined);
  assert.ok(view.coordinator);
  assert.ok(view.files);
  assert.equal(view.activeTab, "overview");
  await view.close();
  assert.ok(handles.every(handle => handle.released));
  assert.equal(view.graphics.closed, true);
});
