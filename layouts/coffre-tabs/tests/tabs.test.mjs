import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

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

function makeLayout({ panelHidden = true, panelActive = "files", systemHidden = false, systemId = "system-status-panel" } = {}) {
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
          children: [
            { id: "files", type: "block", content: { mod: "files", props: { bare: true } } },
            { id: "changes", type: "block", content: { mod: "changes", props: { bare: true } } },
          ],
        },
      ],
    },
  ];
  if (systemId) {
    sheetChildren.push({
      id: systemId,
      type: "column",
      hidden: systemHidden,
      children: [
        { id: "system-status", type: "block", content: { mod: "system-status", props: { node: systemId, bare: true } } },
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
  const { resolveSystemPanel, resolveSystemLabel, computePanelLayout } = await import("../panel-layout.js");

  const defaultTree = makeLayout();
  assert.equal(resolveSystemPanel(defaultTree, {})?.id, "system-status-panel");

  const legacyTree = makeLayout({ systemId: "system-panel" });
  assert.equal(resolveSystemPanel(legacyTree, {})?.id, "system-panel");

  const customTree = makeLayout({ systemId: "custom-sys" });
  assert.equal(resolveSystemPanel(customTree, { systemNode: "custom-sys" })?.id, "custom-sys");
  assert.equal(resolveSystemPanel(makeLayout({ systemId: null }), {}), null);

  assert.equal(resolveSystemLabel({}), "系统状态");
  assert.equal(resolveSystemLabel({ language: "en" }), "System");
  assert.equal(resolveSystemLabel({ systemLabel: "监控" }), "监控");

  const wide = computePanelLayout({ tabRoom: 600, enabled: ["files", "changes"], hasSystemPanel: true, systemLabel: "系统状态" });
  assert.equal(wide.panelLabels, true);
  assert.equal(wide.panelIcons, true);

  const medium = computePanelLayout({ tabRoom: 220, enabled: ["files", "changes"], hasSystemPanel: true, systemLabel: "系统状态" });
  assert.equal(medium.panelLabels, false);
  assert.equal(medium.panelIcons, true);

  const tiny = computePanelLayout({ tabRoom: 150, enabled: ["files", "changes"], hasSystemPanel: true, systemLabel: "系统状态" });
  assert.equal(tiny.panelLabels, false);
  assert.equal(tiny.panelIcons, false);

  const noSystem = computePanelLayout({ tabRoom: 260, enabled: ["files", "changes"], hasSystemPanel: false, systemLabel: "系统状态" });
  assert.equal(noSystem.panelLabels, true);
  assert.equal(noSystem.panelIcons, true);
});

test("coffre-tabs renders system-status button right beside Files and Changes before window controls", async () => {
  const { default: CoffreTabs } = await import("../main.js");
  storage.clear();
  host.runs = [];
  host.shared.clear();
  host.shared.set("workspace.panels", ["files", "changes"]);
  host.spaces = [{ id: "sp-1", active: true, tabs: [{ id: "tb-1", name: "Terminal", named: false, active: true }] }];
  host.panes = [{ tab: "tb-1", pane: "p-1", program: { name: "zsh" } }];
  host.window = { platform: "windows", buttons: true, maximized: false, titlebar: "none", fullscreen: false };
  host.props = { systemNode: "system-status-panel", language: "zh" };
  host.layout = makeLayout({ panelHidden: false, panelActive: "files", systemHidden: false });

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
  assert.equal(systemBtn.attrs.bg, host.theme.selected);
  assert.ok(systemBtn.nodes.includes("系统状态"));

  systemBtn.handlers.on_click({}, cx);
  assert.deepEqual(host.runs.at(-1), { cmd: "layout.toggle", args: { id: "system-status-panel" } });

  const filesBtn = findEl(tree, "panel-files");
  filesBtn.handlers.on_click({}, cx);
  assert.deepEqual(host.runs.at(-1), { cmd: "layout.hide", args: { id: "panel" } });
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
  host.layout = makeLayout({ systemId: null });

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
  host.props = { systemNode: "system-status-panel", language: "zh" };
  host.layout = makeLayout({ panelHidden: true, systemHidden: true });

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

  // Disabled built-in panels: system-status still shows without leading separator margin.
  host.shared.set("workspace.panels", []);
  view.rowWidth = 600;
  const soloTree = view.render(cx);
  assert.equal(findEl(soloTree, "panel-files"), null);
  assert.equal(findEl(soloTree, "panel-changes"), null);
  const soloSys = findEl(soloTree, "panel-system-status");
  assert.ok(soloSys);
  assert.equal(soloSys.attrs.ml, undefined);
});

test("layouts/coffre.json wires coffre-tabs beside Files and Changes and removes sidebar system launcher", () => {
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
  assert.equal(tabs?.content?.props?.systemNode, "system-status-panel");

  const sheet = find(doc, "sheet");
  const sheetIds = (sheet?.children ?? []).map(c => c.id);
  assert.deepEqual(sheetIds, ["main", "panel", "system-status-panel"]);

  const sysBlock = find(doc, "system-status");
  assert.equal(sysBlock?.content?.mod, "system-status");
  assert.equal(sysBlock?.content?.props?.node, "system-status-panel");
  assert.equal(sysBlock?.content?.props?.bare, true);

  for (const gap of ["4", "8", "12"]) {
    assert.ok(doc.options.pane_gaps.set[gap]["panel"], `pane_gaps ${gap} should style panel`);
    assert.ok(doc.options.pane_gaps.set[gap]["system-status-panel"], `pane_gaps ${gap} should style system-status-panel`);
  }
});
