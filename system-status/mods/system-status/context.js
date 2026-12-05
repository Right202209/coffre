export function findNode(tree, id) {
  if (!tree || typeof tree !== "object") return null;
  if (tree.id === id) return tree;
  for (const child of tree.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function isSystemPanel(node) {
  return node.content?.mod === "system-status" && !node.content.props?.launcher;
}

export function findSharedPanel(tree, nodeId) {
  const panel = findNode(tree, "panel");
  const stack = panel?.children?.find(child => child.id === "panel-body" && child.type === "stack");
  const child = stack?.children?.find(child => isSystemPanel(child) && (!nodeId || child.id === nodeId));
  return child ? { panel, stack, child } : null;
}

export function currentTarget(spaceList, focus, machineList, options = {}) {
  const space = options.space ? spaceList.find(s => s.id === options.space)
    : spaceList.find(s => s.id === focus?.space) ?? spaceList.find(s => s.active);
  if (!space) return { machine: null, name: "", connection: "no-session", space: null };
  const machine = space.machine;
  const info = machineList.find(m => m.name === machine);
  // Only registered cores have an official exec route. Do not inspect the terminal's command/credentials.
  return { machine, name: machine ?? "local", space: space.id,
    connection: info ? info.layout : "unsupported" };
}

export function panelVisible(tree, options, paneList, focus, win = null) {
  if (win?.visible === false) return false;
  if (typeof options.visible === "boolean") return options.visible;
  if (typeof options.overlay === "string") return true;
  if (options.pane) {
    const pane = paneList.find(p => p.pane === options.pane);
    if (!pane || pane.tab !== focus?.tab) return false;
    const zoomed = paneList.find(p => p.tab === pane.tab && p.zoomed);
    return !zoomed || zoomed.pane === pane.pane;
  }
  let copies = 0, shown = false;
  function visit(node, visible) {
    if (!node || typeof node !== "object") return;
    const active = visible && !node.hidden;
    if (options.node ? node.id === options.node : isSystemPanel(node)) {
      copies++; shown ||= active;
    }
    for (const child of node.children ?? []) visit(child, active && (node.type !== "stack" || node.active === child.id));
    // Floating drawers lack a universal exposure event; their owner may pass explicit visibility.
  }
  visit(tree, true);
  return copies ? shown : false;
}
