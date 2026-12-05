import { findNode } from "./sidebar.js";

const DEFAULT_SYSTEM_NODES = ["system-status-panel", "system-panel"];
const MIN_TAB_WIDTH = 110;
const NARROW_TAB_THRESHOLD = 145;
const FILES_LABEL_WIDTH = 64;
const CHANGES_LABEL_WIDTH = 86;
const ICON_BUTTON_WIDTH = 32;
const SYSTEM_BUTTON_GAP = 2;

export function resolveSystemPanel(root, options = {}) {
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

export function computePanelLayout({ tabRoom, enabled = [], hasSystemPanel = false, systemLabel = "系统状态" }) {
  const builtinCount = enabled.filter(panel => panel === "files" || panel === "changes").length;
  const builtinWidth = (enabled.includes("files") ? FILES_LABEL_WIDTH : 0)
    + (enabled.includes("changes") ? CHANGES_LABEL_WIDTH : 0);
  const systemGap = hasSystemPanel && builtinCount > 0 ? SYSTEM_BUTTON_GAP : 0;
  const panelWidths = builtinWidth + (hasSystemPanel ? estimateLabelWidth(systemLabel) + systemGap : 0);
  const iconWidths = (builtinCount + (hasSystemPanel ? 1 : 0)) * ICON_BUTTON_WIDTH + systemGap;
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
