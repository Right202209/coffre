import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, run, settings, checking, nextCommand } from "herdr";
import { findNode, findSharedPanel, panelVisible } from "./context.js";

// Compatibility for existing personal layouts. Coffre launches panels from its tab row.
export class SystemStatusLauncher {
  constructor(options, cx) {
    this.options = options;
    this.handle = cx.focus_handle();
    this.lastSidebarPx = findNode(layout(), "sidebar")?.size?.px;
    this.width = this.lastSidebarPx ?? 268;
    if (!checking()) {
      this.commandTask = cx.spawn(async cx => {
        for (;;) {
          const command = await nextCommand();
          if (!command) break;
          if (command === "focus") this.handle.focus();
          cx.notify();
        }
      });
    }
  }
  close() {
    this.commandTask?.cancel();
    this.handle.release();
  }
  toggle() {
    const tree = layout();
    const sharedPanel = findSharedPanel(tree, this.options.node);
    if (sharedPanel) {
      const { panel, stack, child } = sharedPanel;
      if (panelVisible(tree, { node: child.id }, [], null)) {
        run("layout.hide", { id: panel.id });
      } else {
        run("layout.select", { stack: stack.id, child: child.id });
        run("layout.show", { id: panel.id });
      }
      return;
    }
    const targetId = this.options.node ?? "system-status-panel";
    if (findNode(tree, targetId)) run("layout.toggle", { id: targetId });
    else run("mod.open", { name: "system-status" });
  }
  render(t, l) {
    const tree = layout();
    const targetId = findSharedPanel(tree, this.options.node)?.child.id ?? this.options.node ?? "system-status-panel";
    const active = panelVisible(tree, { node: targetId }, [], null);
    const sidebarPx = findNode(tree, "sidebar")?.size?.px;
    if (typeof sidebarPx === "number" && sidebarPx !== this.lastSidebarPx) {
      this.lastSidebarPx = sidebarPx;
      this.width = sidebarPx;
    }
    const narrow = this.width < 160;
    const focused = this.handle.is_focused();
    const zoom = Number(settings()?.zoom) || 1;
    return h_flex().id("system-status-launcher").size_full().bg(t.chrome).px(narrow ? 0 : 8)
      .items_center().when(narrow, el => el.justify_center()).text_size(12.5).overflow_hidden()
      .track_focus(this.handle)
      .on_size_change((size, cx) => {
        const width = size.width / zoom;
        if (Math.abs(width - this.width) > 1) { this.width = width; cx.notify(); }
      })
      .on_key_down((e, cx) => {
        if (e.key === "enter" || e.key === "space") { this.toggle(); cx.stop_propagation(); }
        else if (e.key === "escape") { run("pane.go", { direction: "right" }); cx.stop_propagation(); }
      })
      .child(h_flex().id("toggle-system-status").h(28)
        .when(narrow, el => el.w(28).justify_center().tooltip(l.system))
        .when(!narrow, el => el.w_full().px(8).gap(9))
        .items_center().rounded(7).cursor_pointer()
        .when(active || focused, el => el.bg(t.selected).text_color(t.foreground))
        .when(!active && !focused, el => el.text_color(t.muted))
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => this.toggle())
        .child(svg("mods/system-status/system.svg").size(14).flex_none().when(active, el => el.text_color(t.accent)))
        .when(!narrow, el => el.child(div().flex_1().min_w(0).truncate().child(l.system)))
        .when(!narrow && active, el => el.child(div().size(5).flex_none().rounded_full().bg(t.accent))));
  }
}
