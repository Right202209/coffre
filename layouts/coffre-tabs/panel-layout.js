import { findNode } from "./sidebar.js";

const DEFAULT_SYSTEM_NODES = ["system-status-panel", "system-panel"];
const MIN_TAB_WIDTH = 110;
const NARROW_TAB_THRESHOLD = 145;
const FILES_LABEL_WIDTH = 64;
const CHANGES_LABEL_WIDTH = 86;
const ICON_BUTTON_WIDTH = 32;
const BUILTIN_PANELS = [
  { id: "files", label: "Files", icon: "mods/files/file.svg", labelWidth: FILES_LABEL_WIDTH },
  { id: "changes", label: "Changes", icon: "mods/changes/changes.svg", labelWidth: CHANGES_LABEL_WIDTH },
];

function nodeVisible(root, id, visible = true) {
  if (!root || typeof root !== "object") return false;
  const active = visible && !root.hidden;
  if (root.id === id) return active;
  return (root.children ?? []).some(child => nodeVisible(child, id,
    active && (root.type !== "stack" || root.active === child.id)));
}

export function resolveStandaloneSystemPanel(root, options = {}) {
  if (!root || typeof root !== "object") return null;
  if (typeof options?.systemNode === "string" && options.systemNode) {
    return findNode(root, options.systemNode);
  }
  for (const id of DEFAULT_SYSTEM_NODES) {
    const found = findNode(root, id);
    if (found) return found;
  }
  return null;
}

export function resolveSystemLabel(options = {}) {
  if (typeof options?.systemLabel === "string" && options.systemLabel.trim()) {
    return options.systemLabel.trim();
  }
  return options?.language === "en" ? "System" : "系统状态";
}

function estimateLabelWidth(label) {
  let textWidth = 0;
  for (const ch of String(label ?? "")) {
    textWidth += ch.codePointAt(0) > 0xff ? 13 : 7;
  }
  return Math.max(FILES_LABEL_WIDTH, 38 + textWidth);
}

// Every entry uses the same tab-row control; only legacy standalone targets toggle separately.
export function resolvePanelEntries(root, workspacePanels = ["files", "changes"], options = {}) {
  const panel = findNode(root, "panel"), body = findNode(panel, "panel-body");
  const available = body?.type === "stack" ? body.children ?? [] : [];
  const requested = Array.isArray(workspacePanels) ? workspacePanels : ["files", "changes"];
  const panels = BUILTIN_PANELS
    .filter(entry => requested.includes(entry.id) && available.some(child => child.id === entry.id))
    .map(entry => ({ ...entry, active: nodeVisible(root, entry.id) }));
  const system = available.find(child => child.content?.mod === "system-status" && !child.content.props?.launcher);
  const standalone = system ? null : resolveStandaloneSystemPanel(root, options);
  if (system || standalone) {
    const label = resolveSystemLabel(options);
    panels.push({ id: system?.id ?? "system-status", label, icon: "mods/system-status/system.svg",
      labelWidth: estimateLabelWidth(label), standalone, active: nodeVisible(root, (system ?? standalone).id) });
  }
  return { panel, body, panels, enabled: panels.filter(entry => !entry.standalone).map(entry => entry.id) };
}

export function computePanelLayout({ tabRoom, panels = [] }) {
  const panelWidths = panels.reduce((width, entry) => width + entry.labelWidth, 0);
  const iconWidths = panels.length * ICON_BUTTON_WIDTH;
  const panelLabels = tabRoom >= MIN_TAB_WIDTH + panelWidths;
  const panelIcons = panelLabels || tabRoom >= MIN_TAB_WIDTH + iconWidths;
  const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
  return {
    panelWidths,
    iconWidths,
    panelLabels,
    panelIcons,
    tabWidth,
    narrowTab: tabWidth < NARROW_TAB_THRESHOLD,
  };
}
