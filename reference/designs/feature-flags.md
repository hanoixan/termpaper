# Feature flags (experimental features)

The owner's request ("Feature flags", in the project's private task list): a feature can call itself experimental, so that it can be
turned on or off in the config, read at the next start. Experimental features sit in an `experimental`
section and are off by default. The section shows in settings.json and, in the Settings panel between
Updates and About Termpaper, as Experimental.

## Mechanism

**Declaring a flag.** There is one registry: `src-tauri/contract.json`, under `experimental.flags`. It is
the file the two sides already share. Each flag is:

```json
{ "id": "screenSpace", "label": "Screen space backgrounds", "description": "One picture across every monitor.", "sides": ["ts", "rust"] }
```

`build.rs` checks each flag: the id is camelCase and used once, the label and description are not empty,
and the sides are `"ts"` and/or `"rust"`. It then writes `EXPERIMENTAL_FLAGS` for both sides,
`crate::contract::EXPERIMENTAL_FLAGS` and `src/generated/contract.ts`, the latter with an `ExperimentalId`
type of the ids. A `cargo check` brings the generated file up to date. Declared today (2026-12-19), all off: `commandBlocks`, `recipes`, `hints`, `sshHosts` and `themes`, the five picks of the competitor audit.

**settings.json.** The key is `experimental.<id>`, a boolean in the `experimental` object:

```json
{ "experimental": { "screenSpace": false } }
```

The frontend writes every declared flag at its default (`false`), so the section shows in the file. An id
that no flag declares (from another version, or a flag since removed) is kept as it was and saved back. It
is ignored, not an error. A declared id with a value that is not a boolean reads as `false`.

**Read once.** `src-tauri/src/experimental.rs` `init` reads the section in `setup`, next to
`frame::init`, and keeps it in a `OnceLock` for the run. Every window gets the same values through
`window_platform`'s `experimental` field. `main.ts` hands them to `freezeExperimental`, which takes the
first values only. A change in the file or in Settings applies at the next start. Each Experimental row
in Settings says "Takes effect when Termpaper next starts." The flags turned on are logged at the start.

**API.**

| Side | Call | Answer |
|---|---|---|
| TS | `isExperimentalEnabled(id: ExperimentalId)` (`src/experimental.ts`) | The run's value. `false` before the freeze and for an undeclared id; an undeclared id is also a type error. |
| TS | `experimentalFlags()` | The declared flags, in contract order (the Settings section). |
| Rust | `experimental::enabled(id)` | The run's value. In debug builds it asserts that the flag declares `"rust"`. |

**Settings.** `SettingsPanel.addExperimental` adds the Experimental group after Updates and before About Termpaper (the owner's placement, 2026-12-19). It has one
checkbox per flag (`data-setting="experimental.<id>"`), the flag's description, and the restart note.
Search finds a row by its label and by "Experimental". With no flags declared, the group and its
table-of-contents entry are not made. The checkboxes show the saved values, which may differ from the
run's values until the next start.

**Gating a feature.** Add the flag to contract.json and build. Then, at each entry point, ask
`isExperimentalEnabled` / `experimental::enabled` before the feature registers anything: menu items, key
bindings, Settings rows and pane-config rows, drop targets, watchers. With the flag off, the feature must
be absent, not hidden or disabled. Tauri commands stay registered, because contract.json lists them and a
test checks the list. A gated command refuses with an error while its flag is off. A saved setting of a
gated feature stays in the file and is not acted on.

**Tests.** `tests/experimental.test.ts` covers the registry against contract.json, the default off, the
start-up freeze, unknown ids being kept, and the panel section with its search. These tests use a flag of
their own (`setExperimentalFlagsForTests`). `experimental.rs` has the Rust tests.

## Decision (2026-12-08)

The owner's decision, after the harness coverage runs (`reference/designs/harness-coverage.md`): **no feature of the
MVP is gated.** Experimental flags are for post-MVP changes: as far as is known now, Termpaper ships with no flags at
all. The
table below is kept as the stability record of 2026-12-08; its verdicts are not acted on.

## Recommendations

The evidence comes from the RFC's implementation status table (`spec/termpaper-rfc.md`; then Appendix B.1, so "B.1 row" below means a row of that table as it stood), the designs in
`reference/designs/`, the work planned after the first release, the harness regression report of 2026-11-28 (998 runs,
"steps with failures" means steps with at least one failure in their history on that platform), and git
history. Nothing is gated yet: the owner picks the set.

Verdicts: **recommend** (gate it now), **consider** (worth it, but it costs something), **keep on** (gating
would do harm, or would gain nothing).

| # | Flag id | Feature | Where it lives | Evidence of instability | What gating hides | Cost / risk of gating | Verdict |
|---|---|---|---|---|---|---|---|
| 1 | `tintedContent` | `tn`: tinted line feed content, drawn from snapshots of its page | `src/protocol/handlers/line-feed.ts`, `src/protocol/placement.ts`, `src/segment-manager.ts`, vendored xterm patch 35 | Newest renderer path (merge e19b2fc8, days old). B.1 row 27: snapshots are taken up to 10 a second, one at a time; a page that changes only by drawing on a canvas is not snapshotted again; the DOM renderer does not draw `tn`, and a `tn` item, its frame hidden, does not show there. Depends on the vendored xterm, which must become a fork before release. | The tint and its snapshot loop. The item is drawn as `nf` content (which `tn` implies), untinted. | Low: one branch where `tn` is read, and the protocol still parses the key. The RFC gives no fallback for an unsupported `tn`, so a gated build needs a B.1 row for it. | **recommend** |
| 2 | `openWith` | Open With and URL handlers on macOS (scripts, `x-man-page:`, `ssh:`) | `src-tauri/src/open_with.rs` (`RunEvent::Opened`), `src-tauri/macos/Info.plist` | default-terminal.md: "Not run on a Mac in this change"; an open also opens the main window, which Terminal.app does not. It turns URLs into commands (`ssh`), which is attack surface even with options refused. | Opened scripts and URLs are not acted on (logged). | Not fully absent: the Info.plist declarations are static, so Finder still lists Termpaper under Open With. An open with the flag off starts Termpaper and does nothing more. Rust only. | **recommend** |
| 3 | `screenSpace` | Screen-space backgrounds (one picture across every monitor) | `src/screen-space.ts`, `src/settings.ts` `backgroundScreenSpace`, `src-tauri/src/screen_space.rs` (`screen_geometry`, `screen_space_watch`), Settings row and pane-config `background.screenSpace` | Planned after the first release: the background lags drags by 3.5 to 7.9 px with 2.6 to 6.3 px of stutter, and prediction was dropped. Not available on Wayland without KWin. Harness `screen-space`: steps with failures on every platform (Windows 4 of 10); on WSL 4 steps have never passed. | Settings' Screen space row, the pane override, and the watchers. A saved `true` is ignored. | Low to medium: TS (two Settings rows, `startScreenSpace`) and Rust (two commands refuse). | **recommend** |
| 4 | `backgroundSound` | Background pages that react to the system's sound | `src-tauri/src/system_sound.rs`, `system_sound_mac.rs` (`background_sound`), `src/settings.ts` `backgroundSound`, Settings row | It captures the system audio output, with separate code on each platform. Harness `gpu-backgrounds`, which covers the "sound only when asked" steps: 36 of 59 steps have failures on Windows, 25 on WSL, and none is stable. | The "Backgrounds may react to sound" row. No capture starts; pages animate by themselves, as with the setting off. | Low: already a setting that defaults to off. Gating removes the row and the capture code path. | **recommend** |
| 5 | `paneDrag` | Dragging panes by their bar, and dropping tabs into panes, within a window and between windows | `src/pane-drag.ts`, `src/pane-drop.ts`, `src/tab-drag.ts`, `src/split-view.ts`, `src/tab-manager.ts`; Rust `drop_pointer` / tear-off | Merged recently (7e59b45f). The harness `pane-drag` check is newer than the regression report, so it has no stable runs on any platform, and it has a manual step. It builds on cross-window pointer handoff, which is the most platform-specific path (Wayland places no windows). | Dragging from a pane's bar, and the drop halves when a tab is over a pane. Tab reordering and tear-off stay. | Low to medium: one drag-start entry and one drop-target check. Users who have learned it lose it until they turn it on. | **recommend** |
| 6 | `contentUnderText` | Line feed content under the text by default, with masks (`m`) and `nf` | `src/protocol/placement.ts`, `src/protocol/handlers/line-feed.ts`, `src/protocol/page-input.ts` (the shield), vendored xterm patch 34 | Same merge as #1. Two features were made and reverted during it (raising a page that has the keyboard; the shield keeping a modal press). The shield over WebGL's link layer was a late fix. B.1 row 27: under the DOM renderer `m` acts as `d` and `nf` is not drawn. The `line-feed-placement` check has no stable runs yet. | Every item is drawn over the text (as with `ov`), and `m` and `nf` are ignored. | High: RFC 8.2 and 8.4 make "under" the default, and both clients and the examples (footer, backdrop, masked, nofg) assume it. With the flag off, Termpaper departs from its own RFC by default. Gate this only if the RFC says "over" is a conforming fallback. | **consider** |
| 7 | `webpageBackgrounds` | Webpage backgrounds (Background type: Webpage), the animated pages that ship | `src/background-page.ts`, `src/background-options.ts`, `src-tauri/src/background_page.rs`, `backgrounds/`, Settings and pane-config rows | Harness `background-page`: none of its steps is stable on any platform (5 of 21 with failures on Windows, 5 of 22 on the Linux test machine, 4 of 21 on WSL). `gpu-backgrounds` fails broadly (above). `webkit-iframe-leaks.md` documents WebKit leaking iframes. | The Webpage type and its rows (address, page settings, network, Animate without a GPU, sound). A saved webpage falls back to the color. | High: a headline feature, with 20 pages shipped by the installers (ship.json). Off by default, the installed pages are unreachable. #4 alone takes out the riskiest part. | **consider** |
| 8 | `screenCaptureFreeze` | Frozen Content Capture: Screen capture | `src/freeze/`, `src-tauri/src/capture.rs`, Settings > Content | B.3: the macOS path uses two private WebKit selectors, which may break between releases and may be a problem for App Store review. Windows pauses frames through DevTools. Linux has been checked only by a WSL script. | The Frozen Content Capture row; Page render always. | Low: already opt-in, defaulting to Page render. Gating removes a row from the owner's settings order. | **consider** |
| 9 | `rowCollapse` | Row collapse in step with the shell (RFC 8.1 MAY) | `src/collapse.ts` (`collapseAllowed`) | B.1 row 26: designed for macOS and Linux but not run there. A heuristic decides by shell (WSL and SSH on Windows; never PowerShell, cmd or Git Bash). | Rows are never collapsed, as in PowerShell panes today. | Low: one check. Its effects are subtle to users, so the flag would mostly protect untested platforms. | **consider** |
| 10 | — | Administrator mode (the elevated instance) | `src-tauri/src/spawn/channel.rs`, `spawn/instance.rs` | Merged and reviewed (c2181720). | — | Harmful: the split is what stops an elevated app from serving an unelevated caller's `-w`. Turning it off would merge the two and run commands elevated. | **keep on** |
| 11 | — | Allow Page Content (Ask First / Always / Ignore) | `src/protocol/content-mode.ts`, `src/consent-prompt.ts` | Core of the RFC 6.7 consent model. | — | Harmful: gating a safety control leaves either no consent or no content. | **keep on** |
| 12 | — | Canvas mode (canvas pages, textures, interactive cells) | `src/canvas/`, `src/protocol/handlers/canvas.ts` | The protocol's core (RFC 9), the most tested path (the canvas self-test suite, the examples' parity). | — | Gating it removes the reason the RFC exists. | **keep on** |
| 13 | — | Alternate scroll (wheel to arrows on the alternate screen) | vendored xterm patch 33, `tests/alternate-scroll.test.ts` | Matches Windows Terminal, VTE, kitty, Alacritty and Ghostty. The tmux bug is fixed and tested, and programs can turn it off with DECRST 1007. | — | Needs a new xterm option for little gain. | **keep on** |
| 14 | — | Audio: page sound unlock, Mute Window Audio, Mute at window start | `src/audio/`, `src-tauri/src/audio.rs` | Built on the browser's own autoplay policy. Mute is a control the user relies on. | — | Gating it would leave pages either silent or unmutable. | **keep on** |
| 15 | — | `termpaper -e` / `--` / `--silent` | `src-tauri/src/cli.rs`, `silent.rs`, `spawn/client.rs` | Unit tested. Launchers (xdg-terminal-exec, x-terminal-emulator) depend on it. | — | The desktop entries declare `-e`, so gating it breaks launchers. | **keep on** |
| — | (none) `defaultTerminalWindows` | Windows default-terminal handoff (`ITerminalHandoff3`) | `src-tauri/src/win_default_terminal.rs`, `win_handoff_server.rs` | Built without a flag: the Settings switch (off by default) is the opt-in. | — | Nothing to gate: nothing changes until the user turns the switch on. | (not flagged) |

**Recommended set:** `tintedContent`, `openWith`, `screenSpace`, `backgroundSound` and `paneDrag`. To
consider: `contentUnderText` (only with an RFC fallback rule), `webpageBackgrounds`,
`screenCaptureFreeze` and `rowCollapse`.
