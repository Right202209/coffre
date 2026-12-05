import assert from "node:assert/strict";
import test from "node:test";
import { currentTarget, findNode, findSharedPanel, panelVisible } from "../context.js";

const sheetLayout = (panelHidden = false, stackActive = "files") => ({
  id: "root",
  type: "row",
  children: [
    { id: "sidebar", type: "column", size: { px: 268 }, children: [] },
    {
      id: "work",
      type: "column",
      children: [
        {
          id: "sheet",
          type: "row",
          children: [
            { id: "main", type: "block", content: { tab: "active" } },
            {
              id: "panel",
              type: "column",
              hidden: false,
              children: [
                {
                  id: "panel-body",
                  type: "stack",
                  active: stackActive,
                  children: [
                    { id: "files", type: "block", content: { mod: "files" } },
                    { id: "status-stack", type: "block", content: { mod: "system-status" } },
                  ],
                },
              ],
            },
            {
              id: "system-status-panel",
              type: "column",
              hidden: panelHidden,
              children: [{ id: "system-status", type: "block", content: { mod: "system-status" } }],
            },
          ],
        },
      ],
    },
  ],
});

test("findNode locates nested layout nodes by id", () => {
  const tree = sheetLayout();
  assert.equal(findNode(tree, "system-status-panel")?.type, "column");
  assert.equal(findNode(tree, "missing"), null);
});

test("the shared panel resolves its System Status child without selecting a standalone copy", () => {
  const tree = sheetLayout(true);
  const panel = findNode(tree, "panel");
  const stack = findNode(tree, "panel-body");
  const child = findNode(tree, "status-stack");
  assert.deepEqual(findSharedPanel(tree), { panel, stack, child });
  assert.deepEqual(findSharedPanel(tree, child.id), { panel, stack, child });
  assert.equal(findSharedPanel(tree, "system-status-panel"), null);
  panel.children = [];
  assert.equal(findSharedPanel(tree), null);
});

test("a visible launcher does not expose an inactive System Status panel", () => {
  const tree = sheetLayout(true);
  tree.children.push({ id: "system-launcher", type: "block", content: { mod: "system-status", props: { launcher: true } } });
  assert.equal(panelVisible(tree, {}, [], null), false);
  findNode(tree, "panel-body").active = "status-stack";
  assert.equal(panelVisible(tree, {}, [], null), true);
  findNode(tree, "panel").hidden = true;
  assert.equal(panelVisible(tree, {}, [], null), false);
});

test("panelVisible respects wrapper column visibility, stack active child, overlay, and window visibility", () => {
  assert.equal(panelVisible(sheetLayout(false), { node: "system-status-panel" }, [], null, { visible: true }), true);
  assert.equal(panelVisible(sheetLayout(true), { node: "system-status-panel" }, [], null, { visible: true }), false);
  assert.equal(panelVisible(sheetLayout(false), { node: "system-status-panel" }, [], null, { visible: false }), false);
  assert.equal(panelVisible(sheetLayout(false, "files"), { node: "status-stack" }, [], null, { visible: true }), false);
  assert.equal(panelVisible(sheetLayout(false, "status-stack"), { node: "status-stack" }, [], null, { visible: true }), true);
  assert.equal(panelVisible(sheetLayout(true), { overlay: "ov-1" }, [], null, { visible: true }), true);
  assert.equal(panelVisible(sheetLayout(true), { overlay: "ov-1" }, [], null, { visible: false }), false);
});

test("currentTarget resolves focused space and machine readiness", () => {
  const spaceList = [
    { id: "s1", active: false, machine: null },
    { id: "s2", active: true, machine: "vps" },
  ];
  const machineList = [{ name: null, layout: "ready" }, { name: "vps", layout: "loading" }];
  assert.deepEqual(currentTarget(spaceList, { space: "s2" }, machineList), {
    machine: "vps", name: "vps", space: "s2", connection: "loading",
  });
  assert.deepEqual(currentTarget([], null, machineList), {
    machine: null, name: "", connection: "no-session", space: null,
  });
});
