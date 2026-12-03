# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

`herdr-mods` (Coffre) is a collection of three standalone native [Herdr](https://herdr.dev/) mods built on `gpui-kit`, `gpui-base`, and `herdr` APIs: `agent-profiles`, `sftp`, and `system-status`. The repository has no build step and zero third-party npm dependencies (Node.js >= 22.15.0; Python 3 + Paramiko for `sftp`).

## Common Commands

```bash
# One-time setup for SFTP Python tests (uv venv / uv pip install also works)
python3 -m venv sftp/.venv
sftp/.venv/bin/python -m pip install -r sftp/requirements.txt

# Run all JS and Python tests
npm test

# Run JS tests only (all three mods)
npm run test:js

# Run SFTP Python tests only (override interpreter with HERDR_MODS_PYTHON=/path/to/python)
npm run test:python

# Validate required bundle files and run `herdr-app check` on every mod
npm run check
```

Running targeted checks and single tests:

```bash
# Single mod static/render check
herdr-app check agent-profiles/mods/agent-profiles
herdr-app check sftp/mods/sftp
herdr-app check system-status/mods/system-status

# Single JS test file (agent-profiles requires --test-isolation=none due to shared registerHooks runtime)
node --test --test-isolation=none agent-profiles/mods/agent-profiles/tests/mod.test.mjs
node --test sftp/tests/model.test.js
node --test system-status/mods/system-status/tests/file-browser.test.mjs

# Single Python test (real SFTP integration tests require local OpenSSH sftp-server; skipped if absent)
sftp/.venv/bin/python -m unittest discover -s sftp/tests -p 'test_*.py' -k test_name -v
```

Installing a mod into `${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/`:
- Copy only `<bundle>/mods/<name>/` (never docs, screenshots, or tests), and use a real directory copy rather than a symlink across app-home boundaries (Herdr's asset loader rejects cross-directory symlinks).
- `sftp` provides `sftp/install.sh` (copies runtime files and sets up `<mod>/.venv` with `sftp/requirements.txt`) and `sftp/install-launcher.py` (optional personal-layout sidebar entry).

## Repository & Mod Architecture

Every top-level mod bundle follows a uniform contract enforced by `scripts/check.sh`:
`<bundle>/README.md`, `<bundle>/RECIPE.md` (rebuild specification), `<bundle>/preview.png` (real native screenshot), and `<bundle>/mods/<name>/` containing `mod.json` (all ship with `place: "none"`), `main.js` (default-exporting a `View` subclass), local ES module helpers, and bundled monochrome SVGs.

### `agent-profiles` (`agent-profiles/mods/agent-profiles/`)
- Dual-mode mod selected by `props().view`: `"profiles"` (900×620 searchable manager dialog) or `"launcher"` (440px quick-launch popup).
- `main.js` extends `AgentLauncher` (`launcher.js`) and hosts `AgentSettings` (`agent-settings.js`).
- Storage & state boundaries:
  - `launch-config.js`: reads/writes default agent arguments (`programs.<agent>.run`) in app-home `programs.json` with atomic compare-and-write.
  - `profiles.js`: manages version-1 named profiles in app-home `agent-launch-profiles.json` (independent argv lists, stable ids, unique names per agent).
  - `order.js`: persists per-machine drag-and-drop order in shared state (`personal-launcher.order`, keyed by machine or `""` locally); last launch uses `personal-launcher.selection`.

### `sftp` (`sftp/mods/sftp/`)
- Dual-pane local/remote file browser dialog (`main.js`), pure state/validation helpers (`model.js`), and a Python 3 + Paramiko backend (`backend.py`).
- Discovers Herdr machines via `hc machine ls --json` and runs SFTP over system `ssh -s … sftp` pipes so `~/.ssh/config`, `ProxyJump`, and SSH agent work with `StrictHostKeyChecking=yes` (never `accept-new`/`no`). User values pass via argv/JSON, never shell interpolation.
- Long transfers spawn detached background Python jobs writing status/cancel files under `<appHome>/data/sftp/jobs/` to bypass Herdr's 30s single-`exec` limit; UI polls every 600ms only while transfers are active, and jobs cancel after a 45s heartbeat timeout if the panel exits abnormally.
- Interactive SSH auth opens a native terminal dialog via `hc run --bg --json --no-parent`. Saved connections live in shared state (`sftp.connections.v1`); credentials are never persisted.

### `system-status` (`system-status/mods/system-status/`)
- Focusable sidebar panel (`main.js`) with two tabs (`overview` and `files`), designed to live in a personal layout block passing `props.node` (and optional `language`, `space`, `visible`, `intervalMs`).
- **Overview tab**: `context.js` resolves target machine and panel visibility; `coordinator.js` shares per-machine samples, 24-point history, request leases, and backoff across panel instances via `shared`/`setShared` (`system-status.v1:<machine JSON>`); `collectors.js`, `protocol.js`, and `metrics.js` run `hc exec` Linux/macOS probes parsed via a bounded hex-framed protocol; `ui.js`, `charts.js`, and `graphics.js` render cards and write dynamic chart SVGs into `<appHome>/data/system-status/` (writing into `mods/` would trigger hot-reload).
- **Files tab**: `file-browser.js`, `file-view.js`, `file-tree.js`, and `files.js` provide a lazy-loaded, per-machine file tree with in-machine `cp`/`mv` via `hc exec` (never falling back to local when a remote is offline). Tree state switches only when `machine` changes—switching spaces, sessions, or terminals on the same machine preserves paths, expansions, selection, scroll, and open forms. Rows are viewport-windowed in `render()` rather than deferred virtual list rows so pointer drag-and-drop works; pointer and `on_size_change` coordinates are normalized by dividing by `settings().zoom`.

## Herdr / GPUI Runtime Rules & Testing Patterns

- **API source of truth**: Read `${HERDR_APP_HOME:-$HOME/.config/herdr-app}/AGENTS.md` and the app-home generated `gpui-kit.d.ts` / `herdr.d.ts`. Do not commit generated `gpui-kit.d.ts`, `herdr.d.ts`, or `jsconfig.json` files (gitignored); keep handwritten `types.d.ts`.
- **No DOM / Node APIs in mod code**: Native GPUI has no DOM, HTML, CSS, `setTimeout`, `setInterval`, or top-level `await`. Never store `cx` for later reuse—each callback must use its own `cx`. Use `cx.spawn` for async tasks and `cx.timer` for periodic work.
- **Deferred virtual list limits**: Do not register pointer/event handlers or create `InputState` inside deferred virtual-list row builders (attach handlers via list `on_item_click` as in `sftp`, or render visible rows directly as in `system-status`).
- **Assets & theming**: Always use `theme()` colors. Asset paths are relative to app home (e.g., `mods/system-status/cpu.svg`); renaming a mod requires updating self-opening mod names and SVG paths.
- **Native module mocking in tests**: `agent-profiles` (`tests/runtime.mjs`) and `system-status` (`tests/native-stubs.mjs`) intercept `"gpui-kit"`, `"gpui-base"`, and `"herdr"` imports with `node:module` `registerHooks` so controllers and views can be tested under plain Node. `sftp/tests/model.test.js` tests pure helpers directly.
- **Verification limits**: `herdr-app check` only verifies initial load and immediate render. Validate async data loads, deferred lists, keyboard/pointer interactions, and `preview.png` screenshots (`herdr-app shot`) inside an isolated Herdr app home before finalizing UI or behavior changes.
