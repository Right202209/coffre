import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { panelVisible } from "../../../system-status/mods/system-status/context.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

const host = {
  spaces: [],
  panes: [],
  layout: null,
  layoutOptions: {},
  props: {},
  shared: new Map(),
  window: { platform: "windows", buttons: true, maximized: false, titlebar: "none", fullscreen: false },
  settings: { zoom: 1 },
  theme: {
    chrome: "#111111",
    background: "#1a1a1a",
    raised: "#222222",
    selected: "#333333",
    hover: "#2a2a2a",
    border: "#444444",
    foreground: "#eeeeee",
    muted: "#999999",
    dim: "#666666",
    accent: "#3b82f6",
    working: "#eab308",
    blocked: "#ef4444",
    done: "#22c55e",
  },
  runs: [],
  overlays: [],
  checking: false,
};

function makeElement(kind, arg = null) {
  const data = { kind, arg, attrs: {}, handlers: {}, nodes: [] };
  const proxy = new Proxy(data, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === "then") return undefined;
      return (...args) => {
        if (key === "when") {
          if (args[0]) args[1](proxy);
        } else if (key === "child") {
          target.nodes.push(args[0]);
        } else if (key === "children") {
          target.nodes.push(...args[0]);
        } else if (key.startsWith("on_")) {
          target.handlers[key] = args.at(-1);
        } else {
          target.attrs[key] = args.length === 1 ? args[0] : args;
        }
        return proxy;
      };
    },
  });
  return proxy;
}

globalThis.__coffreTabsTest = {
  div: () => makeElement("div"),
  svg: src => makeElement("svg", src),
  image: src => makeElement("image", src),
  h_flex: () => makeElement("h_flex"),
  Button: { new: id => makeElement("Button", id).id(id) },
  Scrollbar: { horizontal: id => makeElement("Scrollbar", id) },
  ScrollHandle: { new: () => ({ scroll_to_item() {} }) },
  spaces: () => host.spaces,
  panes: () => host.panes,
  checking: () => host.checking,
  run: (cmd, args) => host.runs.push({ cmd, args }),
  openOverlay: opts => host.overlays.push(opts),
  theme: () => host.theme,
  window: () => host.window,
  shared: key => host.shared.get(key),
  setShared: (key, value) => host.shared.set(key, value),
  layout: () => host.layout,
  layoutOptions: () => host.layoutOptions,
  settings: () => host.settings,
  props: () => host.props,
};

registerHooks({
  resolve(specifier, context, next) {
    if (["gpui-kit", "gpui-base", "herdr"].includes(specifier)) {
      return { url: `coffre-tabs-test:${specifier}`, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    const exportsByUrl = {
      "coffre-tabs-test:gpui-kit": {
        prefix: "export class View {}\n",
        fns: ["div", "svg", "image"],
        objs: [],
      },
      "coffre-tabs-test:gpui-base": {
        prefix: "",
        fns: ["h_flex"],
        objs: ["Button", "Scrollbar", "ScrollHandle"],
      },
      "coffre-tabs-test:herdr": {
        prefix: "",
        fns: ["spaces", "panes", "checking", "run", "openOverlay", "theme", "window", "shared", "setShared", "layout", "layoutOptions", "settings", "props"],
        objs: [],
      },
    }[url];
    if (!exportsByUrl) return next(url, context);
    const fnLines = exportsByUrl.fns.map(name => `export const ${name} = (...args) => globalThis.__coffreTabsTest.${name}(...args);`);
    const objLines = exportsByUrl.objs.map(name => `export const ${name} = globalThis.__coffreTabsTest.${name};`);
    return {
      format: "module",
      shortCircuit: true,
      source: exportsByUrl.prefix + [...fnLines, ...objLines].join("\n"),
    };
  },
});

const storage = new Map();
globalThis.localStorage = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
  clear: () => storage.clear(),
};

function collectIds(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (typeof node.attrs?.id === "string") out.push(node.attrs.id);
  for (const child of node.nodes ?? []) collectIds(child, out);
  return out;
}

function findEl(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.attrs?.id === id) return node;
  for (const child of node.nodes ?? []) {
    const found = findEl(child, id);
    if (found) return found;
  }
  return null;
}

function makeLayout({ panelHidden = true, panelActive = "files", stackSystem = true, standaloneId = null } = {}) {
  const panelChildren = [
    { id: "files", type: "block", content: { mod: "files", props: { bare: true } } },
    { id: "changes", type: "block", content: { mod: "changes", props: { bare: true } } },
  ];
  if (stackSystem) {
    panelChildren.push({ id: "system-status", type: "block", content: {
      mod: "system-status", props: { node: "system-status", hideNode: "panel", bare: true },
    } });
  }
  const sheetChildren = [
    { id: "main", type: "block", content: { tab: "active" } },
    {
      id: "panel",
      type: "column",
      hidden: panelHidden,
      children: [
        {
          id: "panel-body",
          type: "stack",
          active: panelActive,
          children: panelChildren,
        },
      ],
    },
  ];
  if (standaloneId) {
    sheetChildren.push({
      id: standaloneId,
      type: "column",
      children: [
        { id: "system-status", type: "block", content: { mod: "system-status", props: { node: standaloneId, bare: true } } },
      ],
    });
  }
  return {
    id: "root",
    type: "row",
    children: [
      { id: "sidebar", type: "column", size: { px: 268 }, children: [] },
      {
        id: "work",
        type: "column",
        children: [
          { id: "tabs", type: "block", size: { px: 46 }, content: { mod: "coffre-tabs" } },
          {
            id: "work-body",
            type: "row",
            children: [
              { id: "sheet-left-margin", type: "row", hidden: true, children: [] },
              { id: "sheet", type: "row", children: sheetChildren },
            ],
          },
        ],
      },
    ],
  };
}

function makeCx() {
  return {
    notify() {},
    stop_propagation() {},
    timer: { after() {} },
  };
}

test("panel-layout helpers resolve system panel node, label, and responsive budgets", async () => {
  const { resolveStandaloneSystemPanel, resolveSystemLabel, computePanelLayout } = await import("../panel-layout.js");

  const defaultTree = makeLayout({ stackSystem: false, standaloneId: "system-status-panel" });
  assert.equal(resolveStandaloneSystemPanel(defaultTree, {})?.id, "system-status-panel");

  const legacyTree = makeLayout({ stackSystem: false, standaloneId: "system-panel" });
  assert.equal(resolveStandaloneSystemPanel(legacyTree, {})?.id, "system-panel");

  const customTree = makeLayout({ stackSystem: false, standaloneId: "custom-sys" });
  assert.equal(resolveStandaloneSystemPanel(customTree, { systemNode: "custom-sys" })?.id, "custom-sys");
  assert.equal(resolveStandaloneSystemPanel(makeLayout(), {}), null);

  assert.equal(resolveSystemLabel({}), "系统状态");
  assert.equal(resolveSystemLabel({ language: "en" }), "System");
  assert.equal(resolveSystemLabel({ systemLabel: "监控" }), "监控");

  const panels = [{ labelWidth: 64 }, { labelWidth: 86 }, { labelWidth: 90 }];
  const wide = computePanelLayout({ tabRoom: 600, panels });
  assert.equal(wide.panelLabels, true);
  assert.equal(wide.panelIcons, true);

  const medium = computePanelLayout({ tabRoom: 220, panels });
  assert.equal(medium.panelLabels, false);
  assert.equal(medium.panelIcons, true);

  const tiny = computePanelLayout({ tabRoom: 150, panels });
  assert.equal(tiny.panelLabels, false);
  assert.equal(tiny.panelIcons, false);

  const noSystem = computePanelLayout({ tabRoom: 260, panels: panels.slice(0, 2) });
  assert.equal(noSystem.panelLabels, true);
  assert.equal(noSystem.panelIcons, true);
});

test("panel entries discover the system view, ignore launchers, and share one button order", async () => {
  const { resolvePanelEntries } = await import("../panel-layout.js");
  const { findNode } = await import("../sidebar.js");
  const tree = makeLayout({ panelHidden: false, panelActive: "monitor" });
  const body = findNode(tree, "panel-body");
  body.children[2].id = "monitor";
  body.children.unshift({ id: "old-launcher", type: "block", content: { mod: "system-status", props: { launcher: true } } });
  const { panels, enabled } = resolvePanelEntries(tree, ["changes", "files", "files", "unknown"], { systemLabel: "资源监控" });
  assert.deepEqual(panels.map(panel => panel.id), ["files", "changes", "monitor"]);
  assert.deepEqual(enabled, ["files", "changes", "monitor"]);
  assert.equal(panels[2].label, "资源监控");
  assert.equal(panels[2].active, true);
  assert.equal(panels[2].icon, "mods/system-status/system.svg");
  findNode(tree, "work").hidden = true;
  assert.ok(resolvePanelEntries(tree).panels.every(panel => !panel.active));
  body.children.pop();
  assert.deepEqual(resolvePanelEntries(tree).enabled, ["files", "changes"]);
});

test("standalone panel buttons respect hidden ancestors and inactive stacks", async () => {
  const { resolvePanelEntries } = await import("../panel-layout.js");
  const { findNode } = await import("../sidebar.js");
  const tree = makeLayout({ stackSystem: false, standaloneId: "custom-sys" });
  const options = { systemNode: "custom-sys" };
  assert.equal(resolvePanelEntries(tree, [], options).panels[0].active, true);
  findNode(tree, "sheet").hidden = true;
  assert.equal(resolvePanelEntries(tree, [], options).panels[0].active, false);
  findNode(tree, "sheet").hidden = false;
  const sheet = findNode(tree, "sheet");
  sheet.type = "stack";
  sheet.active = "main";
  assert.equal(resolvePanelEntries(tree, [], options).panels[0].active, false);
});

test("system status replaces Files and uses the same button to close the right panel", async () => {
  const { default: CoffreTabs } = await import("../main.js");
  const { findNode } = await import("../sidebar.js");
  storage.clear();
  host.runs = [];
  host.shared.clear();
  host.shared.set("workspace.panels", ["files", "changes"]);
  host.spaces = [{ id: "sp-1", active: true, tabs: [{ id: "tb-1", name: "Terminal", named: false, active: true }] }];
  host.panes = [{ tab: "tb-1", pane: "p-1", program: { name: "zsh" } }];
  host.window = { platform: "windows", buttons: true, maximized: false, titlebar: "none", fullscreen: false };
  host.props = { language: "zh" };
  host.layout = makeLayout({ panelHidden: false });

  const view = new CoffreTabs();
  view.init();
  view.rowWidth = 1000;
  const cx = makeCx();
  const tree = view.render(cx);

  const ids = collectIds(tree);
  const filesIdx = ids.indexOf("panel-files");
  const changesIdx = ids.indexOf("panel-changes");
  const systemIdx = ids.indexOf("panel-system-status");
  const minIdx = ids.indexOf("minimize");

  assert.ok(filesIdx >= 0, "panel-files should render");
  assert.ok(changesIdx === filesIdx + 1, "panel-changes should immediately follow panel-files");
  assert.ok(systemIdx === changesIdx + 1, "panel-system-status should immediately follow panel-changes");
  assert.ok(minIdx > systemIdx, "window controls should appear after panel-system-status");

  const systemBtn = findEl(tree, "panel-system-status");
  assert.equal(systemBtn.attrs.bg, undefined);
  assert.ok(systemBtn.nodes.includes("系统状态"));
  assert.equal(findEl(tree, "panel-files").attrs.bg, host.theme.selected);

  systemBtn.handlers.on_click({}, cx);
  assert.deepEqual(host.runs.splice(0), [
    { cmd: "layout.select", args: { stack: "panel-body", child: "system-status" } },
    { cmd: "layout.show", args: { id: "panel" } },
  ]);
  assert.deepEqual(JSON.parse(storage.get("panels")), { "sp-1": "system-status" });

  findNode(host.layout, "panel-body").active = "system-status";
  const selected = view.render(cx);
  assert.equal(findEl(selected, "panel-system-status").attrs.bg, host.theme.selected);
  assert.equal(findEl(selected, "panel-files").attrs.bg, undefined);
  findEl(selected, "panel-system-status").handlers.on_click({}, cx);
  assert.deepEqual(host.runs.splice(0), [{ cmd: "layout.hide", args: { id: "panel" } }]);
  assert.deepEqual(JSON.parse(storage.get("panels")), { "sp-1": null });
});

test("coffre-tabs restores system status per space and records a close from inside the panel", async () => {
  const { default: CoffreTabs } = await import("../main.js");
  const { findNode } = await import("../sidebar.js");
  storage.clear();
  host.runs = [];
  host.shared.clear();
  host.props = { language: "en" };
  host.spaces = [{ id: "sp-1", active: true }, { id: "sp-2", active: false }];
  host.panes = [];
  host.layout = makeLayout({ panelHidden: false, panelActive: "system-status" });
  storage.set("panels", JSON.stringify({ "sp-2": "changes" }));

  const view = new CoffreTabs();
  view.init();
  const cx = makeCx();
  assert.ok(findEl(view.render(cx), "panel-system-status").nodes.includes("System"));
  const switchSpace = (index, child) => {
    host.spaces.forEach((space, i) => { space.active = index === i; });
    view.render(cx);
    assert.deepEqual(host.runs.splice(0), [
      { cmd: "layout.select", args: { stack: "panel-body", child } },
      { cmd: "layout.show", args: { id: "panel" } },
    ]);
    findNode(host.layout, "panel-body").active = child;
    view.render(cx);
  };
  switchSpace(1, "changes");
  switchSpace(0, "system-status");

  findNode(host.layout, "panel").hidden = true;
  assert.equal(findEl(view.render(cx), "panel-system-status").attrs.bg, undefined);
  assert.deepEqual(JSON.parse(storage.get("panels")), { "sp-1": null, "sp-2": "changes" });
});

test("coffre-tabs restores a remembered panel or closed state on initial load", async () => {
  const { default: CoffreTabs } = await import("../main.js");
  const { findNode } = await import("../sidebar.js");
  for (const remembered of ["files", "changes", "system-status", null]) {
    storage.clear();
    storage.set("panels", JSON.stringify({ "sp-1": remembered }));
    host.runs = [];
    host.spaces = [{ id: "sp-1", active: true }];
    host.layout = makeLayout({ panelHidden: remembered !== null, panelActive: "files" });
    const panel = findNode(host.layout, "panel");
    panel.size = { px: 517 };
    const view = new CoffreTabs();
    view.init();
    const cx = makeCx();
    view.syncPanel(host.spaces[0], panel, findNode(host.layout, "panel-body"), ["files", "changes", "system-status"], cx);
    assert.deepEqual(host.runs, remembered === null
      ? [{ cmd: "layout.hide", args: { id: "panel" } }]
      : [
        { cmd: "layout.select", args: { stack: "panel-body", child: remembered } },
        { cmd: "layout.show", args: { id: "panel" } },
      ]);
    assert.equal(JSON.parse(storage.get("panels"))["sp-1"], remembered);
    assert.equal(panel.size.px, 517);
  }
});

test("unvisited spaces close the shared panel and returning restores a closed choice", async () => {
  const { default: CoffreTabs } = await import("../main.js");
  const { findNode } = await import("../sidebar.js");
  storage.clear();
  host.runs = [];
  host.layout = makeLayout({ panelHidden: false, panelActive: "system-status" });
  const panel = findNode(host.layout, "panel"), body = findNode(host.layout, "panel-body");
  const view = new CoffreTabs();
  view.init();
  const cx = makeCx(), enabled = ["files", "changes", "system-status"];
  view.syncPanel({ id: "sp-1" }, panel, body, enabled, cx);
  view.syncPanel({ id: "sp-new" }, panel, body, enabled, cx);
  assert.deepEqual(host.runs.splice(0), [{ cmd: "layout.hide", args: { id: "panel" } }]);
  panel.hidden = true;
  view.syncPanel({ id: "sp-new" }, panel, body, enabled, cx);
  view.choosePanel({ id: "sp-new" }, "changes", cx);
  panel.hidden = false;
  body.active = "changes";
  view.syncPanel({ id: "sp-new" }, panel, body, enabled, cx);
  panel.hidden = true; // The panel's close button hides its containing column.
  view.syncPanel({ id: "sp-new" }, panel, body, enabled, cx);
  host.runs = [];
  view.syncPanel({ id: "sp-1" }, panel, body, enabled, cx);
  panel.hidden = false;
  body.active = "system-status";
  view.syncPanel({ id: "sp-1" }, panel, body, enabled, cx);
  host.runs = [];
  view.syncPanel({ id: "sp-new" }, panel, body, enabled, cx);
  assert.deepEqual(host.runs, [{ cmd: "layout.hide", args: { id: "panel" } }]);
  assert.deepEqual(JSON.parse(storage.get("panels")), { "sp-1": "system-status", "sp-new": null });
});

test("coffre-tabs can still toggle a standalone system panel in a personal layout", async () => {
  const { default: CoffreTabs } = await import("../main.js");
  storage.clear();
  host.runs = [];
  host.shared.clear();
  host.props = { systemNode: "custom-sys" };
  host.spaces = [];
  host.panes = [];
  host.layout = makeLayout({ stackSystem: false, standaloneId: "custom-sys" });

  const view = new CoffreTabs();
  view.init();
  const cx = makeCx();
  const button = findEl(view.render(cx), "panel-system-status");
  assert.equal(button.attrs.bg, host.theme.selected);
  button.handlers.on_click({}, cx);
  assert.deepEqual(host.runs, [{ cmd: "layout.toggle", args: { id: "custom-sys" } }]);
});

test("coffre-tabs hides system-status button when no system panel node exists in layout", async () => {
  const { default: CoffreTabs } = await import("../main.js");
  storage.clear();
  host.runs = [];
  host.shared.clear();
  host.shared.set("workspace.panels", ["files", "changes"]);
  host.spaces = [{ id: "sp-1", active: true, tabs: [{ id: "tb-1", name: "Terminal", named: false, active: true }] }];
  host.panes = [];
  host.props = {};
  host.layout = makeLayout({ stackSystem: false });

  const view = new CoffreTabs();
  view.init();
  view.rowWidth = 1000;
  const tree = view.render(makeCx());

  assert.ok(findEl(tree, "panel-files"));
  assert.ok(findEl(tree, "panel-changes"));
  assert.equal(findEl(tree, "panel-system-status"), null);
});

test("coffre-tabs handles hidden state, icon-only collapse, empty workspace.panels, and window_drag opt-out", async () => {
  const { default: CoffreTabs } = await import("../main.js");
  storage.clear();
  host.runs = [];
  host.shared.clear();
  host.shared.set("workspace.panels", ["files", "changes"]);
  host.spaces = [{ id: "sp-1", active: true, tabs: [{ id: "tb-1", name: "Terminal", named: false, active: true }] }];
  host.panes = [];
  host.window = { platform: "macos", buttons: false, maximized: false, titlebar: "none", fullscreen: false };
  host.props = { language: "zh" };
  host.layout = makeLayout({ panelHidden: true, panelActive: "system-status" });

  const view = new CoffreTabs();
  view.init();
  const cx = makeCx();

  // Hidden system panel: muted text, no selected background, left mousedown stops window_drag propagation.
  view.rowWidth = 900;
  const hiddenTree = view.render(cx);
  const hiddenBtn = findEl(hiddenTree, "panel-system-status");
  assert.equal(hiddenBtn.attrs.bg, undefined);
  assert.equal(hiddenBtn.attrs.text_color, host.theme.muted);
  let stopped = false;
  hiddenBtn.handlers.on_mouse_down({}, { stop_propagation() { stopped = true; } });
  assert.equal(stopped, true);

  // Narrow width: collapses to icon-only with tooltip.
  view.rowWidth = 280;
  const iconOnlyTree = view.render(cx);
  const iconBtn = findEl(iconOnlyTree, "panel-system-status");
  assert.ok(iconBtn, "panel-system-status should stay visible in icon-only mode");
  assert.equal(iconBtn.nodes.includes("系统状态"), false);
  assert.equal(iconBtn.attrs.tooltip, "系统状态");

  // Very narrow width: hides all panel buttons so active tab retains space.
  view.rowWidth = 180;
  const tinyTree = view.render(cx);
  assert.equal(findEl(tinyTree, "panel-files"), null);
  assert.equal(findEl(tinyTree, "panel-changes"), null);
  assert.equal(findEl(tinyTree, "panel-system-status"), null);

  // System status remains available when both built-in panels are disabled.
  host.shared.set("workspace.panels", []);
  view.rowWidth = 600;
  const soloTree = view.render(cx);
  assert.equal(findEl(soloTree, "panel-files"), null);
  assert.equal(findEl(soloTree, "panel-changes"), null);
  assert.ok(findEl(soloTree, "panel-system-status"));
});

test("Coffre mounts system status in the same right-hand stack as Files and Changes", () => {
  const raw = fs.readFileSync(path.join(repoRoot, "layouts/coffre.json"), "utf8");
  const doc = JSON.parse(raw);

  const find = (node, id) => {
    if (!node || typeof node !== "object") return null;
    if (node.id === id) return node;
    for (const child of node.children ?? []) {
      const hit = find(child, id);
      if (hit) return hit;
    }
    return null;
  };

  assert.equal(find(doc, "system-status-launcher"), null, "sidebar system-status-launcher should be removed");
  assert.ok(find(doc, "agent-profiles-launcher"), "agent-profiles-launcher should remain in sidebar");
  assert.ok(find(doc, "sftp-launcher"), "sftp-launcher should remain in sidebar");

  const tabs = find(doc, "tabs");
  assert.equal(tabs?.content?.mod, "coffre-tabs");

  const sheet = find(doc, "sheet");
  assert.deepEqual(sheet?.children.map(child => child.id), ["main", "panel"]);
  const panel = find(sheet, "panel");
  assert.equal(panel.hidden, true);
  const body = find(panel, "panel-body");
  assert.equal(body.type, "stack");
  assert.deepEqual(body.children.map(child => child.id), ["files", "changes", "system-status"]);
  const sysBlock = body.children[2];
  assert.equal(sysBlock?.content?.mod, "system-status");
  assert.equal(sysBlock?.content?.props?.node, sysBlock.id);
  assert.equal(sysBlock?.content?.props?.hideNode, panel.id);
  assert.equal(sysBlock?.content?.props?.bare, true);

  const options = sysBlock.content.props;
  panel.hidden = false;
  assert.equal(panelVisible(doc, options, [], null), false);
  body.active = sysBlock.id;
  assert.equal(panelVisible(doc, options, [], null), true);
  panel.hidden = true;
  assert.equal(panelVisible(doc, options, [], null), false);

  for (const gap of ["4", "8", "12"]) {
    assert.ok(doc.options.pane_gaps.set[gap]["panel"], `pane_gaps ${gap} should style panel`);
    assert.equal(doc.options.pane_gaps.set[gap]["system-status-panel"], undefined);
  }
});
