import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(modDir, "../..");

const runtime = {};
globalThis.__coffreSettingsTest = runtime;

registerHooks({
  resolve(specifier, context, next) {
    if (["gpui-kit", "gpui-base", "herdr"].includes(specifier)) {
      return { url: `coffre-settings-test:${specifier}`, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    const defs = {
      "coffre-settings-test:gpui-kit": {
        prefix: "export class View {}\n",
        fns: ["div", "svg", "image"],
        objs: [],
      },
      "coffre-settings-test:gpui-base": {
        prefix: "",
        fns: ["h_flex", "v_flex"],
        objs: ["Scrollbar", "InputState", "Input", "TextareaState", "Textarea", "Popup"],
      },
      "coffre-settings-test:herdr": {
        prefix: "",
        fns: [
          "hc", "run", "theme", "themes", "fonts", "updates", "telemetry", "settings", "layouts",
          "shared", "setShared", "appHome", "readTextFile", "writeTextFile", "playSound",
          "props", "openOverlay", "closeOverlay", "notify", "window", "checking", "layout",
          "nextCommand", "knownAgents", "spaces",
        ],
        objs: [],
      },
    }[url];
    if (!defs) return next(url, context);
    const fnLines = defs.fns.map((n) => `export const ${n} = (...args) => globalThis.__coffreSettingsTest.${n}(...args);`);
    const objLines = defs.objs.map((n) => `export const ${n} = {
      new: (...args) => globalThis.__coffreSettingsTest.${n}.new(...args),
      vertical: (...args) => globalThis.__coffreSettingsTest.${n}.vertical(...args),
    };`);
    return { format: "module", shortCircuit: true, source: defs.prefix + [...fnLines, ...objLines].join("\n") };
  },
});

function el(kind, state = null) {
  const data = { kind, state, attrs: {}, handlers: {}, nodes: [] };
  const proxy = new Proxy(data, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === "then") return undefined;
      return (...args) => {
        if (key === "when") { if (args[0]) args[1](proxy); }
        else if (key === "child") target.nodes.push(args[0]);
        else if (key === "children") target.nodes.push(...args[0]);
        else if (key.startsWith("on_")) target.handlers[key] = args.at(-1);
        else target.attrs[key] = args.length === 1 ? args[0] : args;
        return proxy;
      };
    },
  });
  return proxy;
}

function findEl(root, id) {
  if (!root || typeof root !== "object") return null;
  if (root.attrs?.id === id) return root;
  for (const child of root.nodes ?? []) {
    const found = findEl(child, id);
    if (found) return found;
  }
  return null;
}

function setup({ platform = "linux", props = { overlay: "st-overlay" }, programs = null, profiles = null, appUpdateReady = null } = {}) {
  const pending = [], writes = [], runs = [], overlays = [], closed = [], shared = new Map();
  const files = new Map([
    ["settings.json", "{}"],
    ["programs.json", programs ? JSON.stringify(programs) : null],
    ["agent-launch-profiles.json", profiles ? JSON.stringify(profiles) : null],
  ]);
  const agents = [
    { key: "claude", name: "Claude Code", installed: true, run: ["claude"], icon: null },
    { key: "codex", name: "Codex", installed: true, run: ["codex"], icon: null },
  ];
  let cmdResolver = null;
  const timers = [];
  const cx = {
    notify() {},
    stop_propagation() {},
    focus_handle: () => ({ is_focused: () => false, focus() {}, release() {} }),
    spawn(fn) {
      let cancelled = false;
      const p = fn(cx);
      pending.push(p);
      return { cancel() { cancelled = true; }, get cancelled() { return cancelled; } };
    },
    timer: {
      every(ms, fn) { timers.push({ ms, fn }); return { cancel() {} }; },
    },
  };
  const makeInput = ({ value = "" } = {}) => {
    const handlers = {};
    return {
      value: () => value,
      set_value(text) { value = text; },
      edit_value(text) { value = text; handlers.change?.({}, cx); },
      on(event, handler) { handlers[event] = handler; return true; },
      submit(event = { secondary: true }) { handlers.submit?.(event, cx); },
      set_selected_range() {},
      focus() {},
    };
  };
  Object.assign(runtime, {
    div: () => el("div"),
    svg: (p) => el("svg", p),
    image: (p) => el("image", p),
    h_flex: () => el("h_flex"),
    v_flex: () => el("v_flex"),
    Scrollbar: { vertical: (id) => el("Scrollbar", id) },
    InputState: { new: makeInput },
    TextareaState: { new: makeInput },
    Input: { new: (s) => el("input", s) },
    Textarea: { new: (s) => el("textarea", s) },
    Popup: { new: (id, trigger) => el("popup", { id, trigger }) },
    hc: async () => ({ code: 0, stdout: '{"machines":[]}', stderr: "" }),
    run: (name, args) => { runs.push({ name, args }); return null; },
    theme: () => new Proxy({}, { get: () => "#aaaaaa" }),
    themes: () => [{ name: "graphite", light: false, colors: new Proxy({}, { get: () => "#111111" }) }],
    fonts: () => ["JetBrains Mono", "Geist"],
    updates: () => ({
      app: { version: "0.1.21", ready: appUpdateReady, updates: true },
      core: { version: "0.1.21", managed: null, ready: null, updating: false, error: null },
      checked: 1700000000,
      checks: true,
      checking: false,
    }),
    telemetry: () => ({ enabled: true, setting: true, off_because: null, sends: false, draft: null, queued: [], last_sent: null }),
    settings: () => ({ zoom: 1, font_family: "JetBrains Mono", font_size: 13, font_weight: 400, ui_font_family: "Geist", theme_dark: "graphite", theme_light: "paper", terminal_line_height: 1, terminal_cell_width: 1, terminal_scroll_speed: 1 }),
    layouts: () => ["main", "coffre"],
    shared: (k) => shared.get(k),
    setShared: (k, v) => shared.set(k, v),
    appHome: () => "/test/herdr",
    readTextFile: async (p) => files.get(p.split("/").pop()) ?? null,
    writeTextFile: async (p, next, expected) => {
      const name = p.split("/").pop();
      if ((files.get(name) ?? null) !== expected) throw new Error("stale snapshot");
      files.set(name, next);
      writes.push({ name, next });
    },
    playSound: () => null,
    props: () => props,
    openOverlay: (o) => { overlays.push(o); return "overlay-1"; },
    closeOverlay: (id) => { closed.push(id); return null; },
    notify: () => "n1",
    window: () => ({ platform }),
    checking: () => false,
    layout: () => ({ id: "root", children: [{ id: "sidebar", size: { px: 268 } }] }),
    nextCommand: () => new Promise((resolve) => { cmdResolver = resolve; }),
    knownAgents: async () => agents,
    spaces: () => [{ id: "sp-1", active: true, machine: null }],
  });
  return {
    files, writes, runs, overlays, closed, shared, agents, cx, timers,
    sendCommand(cmd) { cmdResolver?.(cmd); },
    async flush() { while (pending.length) await Promise.all(pending.splice(0)); },
    json(name) { return JSON.parse(files.get(name)); },
  };
}

const { default: CoffreSettings } = await import("../main.js");

test("shared agent helper files stay identical to agent-profiles", () => {
  const agentProfilesDir = path.join(repoRoot, "agent-profiles/mods/agent-profiles");
  for (const name of ["agent-settings.js", "launch-config.js", "profiles.js", "order.js", "grip.svg"]) {
    const a = fs.readFileSync(path.join(modDir, name), "utf8");
    const b = fs.readFileSync(path.join(agentProfilesDir, name), "utf8");
    assert.equal(a, b, `${name} should match agent-profiles`);
  }
});

test("coffre-settings opens Agents section and saves Default arguments to programs.json for Start an agent", async () => {
  const f = setup({
    programs: { programs: { claude: { run: ["claude", "--verbose"] } } },
  });
  const view = new CoffreSettings();
  view.init({}, f.cx);
  await f.flush();

  const root = view.render(f.cx);
  assert.ok(findEl(root, "st-s-agents"));
  assert.ok(findEl(root, "settings-agent-claude"));
  const grip = findEl(root, 'settings-grip-["claude","default"]');
  assert.equal(grip.nodes[0].state, "mods/coffre-settings/grip.svg");

  const def = view.agentSettings.currentProfile();
  assert.equal(def.input.value(), "--verbose");
  def.input.edit_value("--model sonnet --dangerously-skip-permissions");
  findEl(view.render(f.cx), "profile-save").handlers.on_click({}, f.cx);
  await f.flush();

  assert.deepEqual(f.json("programs.json").programs.claude.run, [
    "claude",
    "--model",
    "sonnet",
    "--dangerously-skip-permissions",
  ]);
});

test("coffre-settings switches sections, preserves agent drafts, and supports macOS Keyboard", async () => {
  const f = setup({ platform: "macos" });
  const view = new CoffreSettings();
  view.init({}, f.cx);
  await f.flush();

  const draft = view.agentSettings.currentProfile();
  draft.input.edit_value("--draft-flag");

  const root = view.render(f.cx);
  assert.ok(findEl(root, "st-s-keyboard"));
  findEl(root, "st-s-look").handlers.on_click({}, f.cx);
  assert.equal(view.section, "look");
  assert.equal(f.shared.get("coffre-settings.section"), "look");
  assert.ok(findEl(view.render(f.cx), "st-l-coffre"));

  findEl(view.render(f.cx), "st-s-keyboard").handlers.on_click({}, f.cx);
  findEl(view.render(f.cx), "st-option-on").handlers.on_click({}, f.cx);
  await f.flush();
  assert.equal(f.json("settings.json").option_as_alt, "on");

  findEl(view.render(f.cx), "st-s-agents").handlers.on_click({}, f.cx);
  assert.equal(view.agentSettings.currentProfile().input.value(), "--draft-flag");
});

test("Escape cancels active agent drag before closing Settings and checking skips loads", async () => {
  const f = setup();
  const view = new CoffreSettings();
  view.init({}, f.cx);
  await f.flush();

  view.agentSettings.drag = { id: '["claude","default"]', active: true };
  view.render(f.cx).handlers.on_key_down({ key: "escape", modifiers: {} }, f.cx);
  assert.equal(view.agentSettings.drag, null);
  assert.deepEqual(f.closed, []);

  view.render(f.cx).handlers.on_key_down({ key: "escape", modifiers: {} }, f.cx);
  assert.deepEqual(f.closed, ["st-overlay"]);

  const fCheck = setup();
  let probed = false;
  runtime.checking = () => true;
  runtime.knownAgents = async () => { probed = true; return []; };
  const checkedView = new CoffreSettings();
  checkedView.init({}, fCheck.cx);
  assert.equal(probed, false);
  assert.equal(fCheck.timers.length, 0);
  assert.ok(findEl(checkedView.render(fCheck.cx), "settings"));
});

test("sidebar footer view opens Settings, right-clicks to Agents, adapts to rail, and handles commands", async () => {
  const f = setup({ props: { view: "sidebar" }, appUpdateReady: "0.1.22" });
  const view = new CoffreSettings();
  view.init({}, f.cx);

  const expanded = view.render(f.cx);
  const openBtn = findEl(expanded, "open-coffre-settings");
  const addMachineBtn = findEl(expanded, "open-coffre-add-machine");
  assert.ok(openBtn);
  assert.ok(addMachineBtn);

  openBtn.handlers.on_click({}, f.cx);
  assert.deepEqual(f.overlays[0], { mod: "coffre-settings", kind: "dialog", width: 900, height: 620 });

  openBtn.handlers.on_mouse_down({}, f.cx);
  assert.deepEqual(f.overlays[1], { mod: "coffre-settings", kind: "dialog", width: 900, height: 620, props: { section: "agents" } });

  addMachineBtn.handlers.on_click({}, f.cx);
  assert.deepEqual(f.runs, [{ name: "mod.open", args: { name: "machine-add" } }]);

  f.sendCommand("agents");
  await Promise.resolve();
  assert.equal(f.overlays[2]?.props?.section, "agents");

  runtime.settings = () => ({ zoom: 2 });
  expanded.handlers.on_size_change({ width: 88, height: 64 }, f.cx);
  const rail = view.render(f.cx);
  assert.equal(findEl(rail, "open-coffre-add-machine"), null);
  assert.ok(findEl(rail, "open-coffre-settings"));

  await view.close();
  assert.equal(view.commandTask.cancelled, true);
});

test("coffre.json mounts coffre-settings in sidebar-footer while keeping coffre-tabs and agent-profiles", () => {
  const doc = JSON.parse(fs.readFileSync(path.join(repoRoot, "layouts/coffre.json"), "utf8"));
  const findNode = (node, id) => {
    if (!node || typeof node !== "object") return null;
    if (node.id === id) return node;
    for (const child of node.children ?? []) {
      const hit = findNode(child, id);
      if (hit) return hit;
    }
    return null;
  };
  const footer = findNode(doc, "sidebar-footer");
  assert.equal(footer?.content?.mod, "coffre-settings");
  assert.deepEqual(footer?.content?.props, { view: "sidebar" });
  assert.equal(findNode(doc, "agent-profiles-launcher")?.content?.mod, "agent-profiles");
  assert.equal(findNode(doc, "tabs")?.content?.mod, "coffre-tabs");
});
