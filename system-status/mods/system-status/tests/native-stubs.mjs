// Minimal host state for controller tests. Rendering is checked by herdr-app.
export const host = { calls: [], spaces: [], saved: {}, handler: null, zoom: 1, platform: "linux" };
export const hc = args => { host.calls.push(args); return host.handler(args); };
export const spaces = () => host.spaces;
export const settings = () => ({ zoom: host.zoom, wsl: host.wsl });
export const window = () => ({ platform: host.platform });
export const shared = key => host.saved[key];
export const setShared = (key, value) => { host.saved[key] = value; };
export class View {}
export const props = () => host.props ?? {};
export const layout = () => host.layout ?? null;
export const focused = () => host.focused ?? null;
export const machines = () => host.machines ?? [];
export const panes = () => host.panes ?? [];
export const theme = () => host.theme ?? {};
export const checking = () => host.checking ?? true;
export const run = (command, args) => { (host.runs ??= []).push({ command, args }); };
export const nextCommand = async () => null;
export const closeOverlay = id => { host.closedOverlay = id; };
export const appHome = () => { throw new Error("App home is unavailable in controller tests"); };
export const div = () => { throw new Error("Use the native renderer for UI tests"); };
export const svg = div, h_flex = div, v_flex = div, v_virtual_list = div;
export const Scrollbar = {}, Input = {};
export const InputState = {
  new(options = {}) {
    return { text: options.value ?? "", events: {}, focused: false, released: false,
      value() { return this.text; }, set_value(value) { this.text = value; },
      on(event, handler) { this.events[event] = handler; }, focus() { this.focused = true; }, release() { this.released = true; } };
  },
};
export const VirtualListScrollHandle = { new: () => ({ scroll_to_item() {}, release() {} }) };
export function context() {
  const tasks = [];
  return { tasks, notices: 0, clipboard: "", notify() { this.notices++; }, stop_propagation() {},
    focus_handle: () => ({ focus() {}, release() {}, is_focused: () => false }),
    spawn(body) { const task = Promise.resolve().then(() => body(this)); tasks.push(task); return task; },
    write_to_clipboard(text) { this.clipboard = text; },
    async settle() { while (tasks.length) await Promise.all(tasks.splice(0)); },
  };
}
