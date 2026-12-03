import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, props, openOverlay, closeOverlay, checking, layout, settings, nextCommand, run } from "herdr";
import AgentLauncher from "./launcher.js";
import { AgentSettings } from "./agent-settings.js";

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

export default class AgentProfiles extends AgentLauncher {
  init(initialProps, cx) {
    const options = props() ?? {};
    this.view = options.view === "launcher" ? "launcher"
      : options.view === "sidebar" || options.launcher ? "sidebar" : "profiles";
    if (this.view === "launcher") { super.init(initialProps, cx); return; }
    this.handle = cx.focus_handle();
    if (this.view === "sidebar") {
      this.lastSidebarPx = findNode(layout(), "sidebar")?.size?.px;
      this.sidebarWidth = this.lastSidebarPx ?? 268;
      if (!checking()) {
        this.commandTask = cx.spawn(async cx => {
          for (;;) {
            const command = await nextCommand();
            if (!command) break;
            if (command === "focus") this.handle.focus();
            else if (command === "launcher") this.openLauncher();
            else if (command === "profiles") this.openProfiles();
            cx.notify();
          }
        });
      }
      return;
    }
    this.handle.focus();
    this.launcherFocus = cx.focus_handle();
    this.closeFocus = cx.focus_handle();
    this.editor = new AgentSettings({ agent: options.agent, profile: options.profile, machine: options.machine });
    if (!checking()) this.editor.load(cx);
  }

  openLauncher() {
    openOverlay({ mod: "agent-profiles", kind: "popup", width: 440, height: 480,
      props: { view: "launcher", returnToManager: typeof props()?.overlay === "string" && this.view === "profiles" } });
  }

  openProfiles() {
    openOverlay({ mod: "agent-profiles", kind: "dialog", width: 900, height: 620,
      props: { view: "profiles" } });
  }

  closeManager() {
    const overlay = props()?.overlay;
    if (typeof overlay === "string") closeOverlay(overlay);
  }

  async close() {
    this.commandTask?.cancel();
    this.handle?.release();
  }

  renderSidebar(t) {
    const sidebarPx = findNode(layout(), "sidebar")?.size?.px;
    if (typeof sidebarPx === "number" && sidebarPx !== this.lastSidebarPx) {
      this.lastSidebarPx = sidebarPx;
      this.sidebarWidth = sidebarPx;
    }
    const narrow = this.sidebarWidth < 160;
    const focused = this.handle.is_focused();
    const icon = (name, size = 14) => svg(`mods/agent-profiles/${name}.svg`).size(size).flex_none();
    return h_flex().id("agent-profiles-sidebar").size_full().bg(t.chrome).px(narrow ? 0 : 8)
      .items_center().when(narrow, el => el.justify_center()).text_size(12.5).overflow_hidden()
      .track_focus(this.handle)
      .on_size_change((size, cx) => {
        const width = size.width / (Number(settings()?.zoom) || 1);
        if (Math.abs(width - this.sidebarWidth) > 1) { this.sidebarWidth = width; cx.notify(); }
      })
      .on_key_down((e, cx) => {
        if (e.key === "enter" || e.key === "space") { this.openLauncher(); cx.stop_propagation(); }
        else if (e.key === "e" || e.key === "m") { this.openProfiles(); cx.stop_propagation(); }
        else if (e.key === "escape") { run("pane.go", { direction: "right" }); cx.stop_propagation(); }
      })
      .child(h_flex().id("open-agent-launcher").h(28).when(narrow, el => el.w(28).justify_center().tooltip("Agent profiles"))
        .when(!narrow, el => el.flex_1().min_w(0).px(8).gap(9))
        .items_center().rounded(7).cursor_pointer()
        .when(focused, el => el.bg(t.selected).text_color(t.foreground))
        .when(!focused, el => el.text_color(t.muted))
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => this.openLauncher())
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openProfiles(); })
        .child(icon("agents", 14))
        .when(!narrow, el => el.child(div().flex_1().min_w(0).truncate().child("Agents"))))
      .when(!narrow, el => el.child(div().id("open-agent-profiles").size(26).flex_none().flex().items_center().justify_center()
        .rounded(7).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .accessibility_label("Manage agent profiles").tooltip("Manage agent profiles")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.openProfiles(); })
        .child(icon("sliders", 13))));
  }

  render(cx) {
    if (this.view === "launcher") return super.render(cx);
    const t = theme();
    if (this.view === "sidebar") return this.renderSidebar(t);
    const hasOverlay = typeof props()?.overlay === "string";
    const toolbar = h_flex().gap(6).items_center()
      .child(this.editor.button(t, "agent-profiles-open-launcher", "Open launcher", true,
        () => this.openLauncher(), this.launcherFocus))
      .when(hasOverlay, el => el.child(this.editor.button(t, "agent-profiles-close", "Close", true,
        () => this.closeManager(), this.closeFocus)));
    return v_flex().id("agent-profiles-manager").w_full().when(hasOverlay, el => el.h(620)).when(!hasOverlay, el => el.h_full()).min_w(0).min_h(0).bg(t.popover)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          if (this.editor.drag) this.editor.cancelDrag(cx);
          else this.closeManager();
          cx.stop_propagation();
        } else if (e.key === "enter" && (e.modifiers.control || e.modifiers.platform)) {
          const item = this.editor.current(), profile = this.editor.currentProfile(item);
          if (this.editor.visibleEntries().some(entry => entry.agent === item && entry.profile === profile)) {
            this.editor.save(item, profile, cx); cx.stop_propagation();
          }
        }
      })
      .child(v_flex().id("agent-profiles-scroll").flex_1().min_w(0).min_h(0).overflow_y_scrollbar()
        .child(div().p(20).min_w(0).child(this.editor.render(t, toolbar))));
  }
}
