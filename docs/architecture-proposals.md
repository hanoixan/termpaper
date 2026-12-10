# Architecture proposals

Larger changes from the December 2026 code reviews that would make Termpaper more robust and easier to maintain. The reviews' local findings were fixed in place; these are the changes still open. Each says what it fixes. They are ordered by leverage within each area.

Done since the first review: `main()` split into wiring steps (`src/window/`); `split-view.ts`, `tab-manager.ts` and `settings-panel.ts` split into focused modules; one Windows FFI module (`src-tauri/src/platform/win.rs`) with one owned handle type; the Rust files over 2,600 lines split; the maintainer-only files out of the repository; `docs/development.md`.

## Release

1. **CI on pull requests.** The only workflow (`release.yml`) is started by hand. A `ci.yml` that runs what `scripts/ci.ps1` runs, on Windows and Ubuntu (macOS optional), would catch breakage before merge. Keeping the step list in one manifest that both read would stop the local and hosted runs drifting apart.

## Protocol

1. **One conformance corpus for every implementation.** The TypeScript terminal, the Python client and the C client already drifted on key grammar, duplicate keys and unknown-key handling. `fixtures/1338/` covers scopes and hashing; extending it to every grammar and multipart rule (byte streams in, expected messages or errors out), generated from the RFC's tables where possible, is the most effective guard against drift.
2. **Byte-oriented payload assembly.** Payloads are assembled as strings, then decoded: about four times the payload size at peak (about 1 GiB for a 256 MiB blob). Decoding each part to bytes as it arrives, and streaming into gunzip, blob storage and an incremental SHA-256, removes the peak and makes the post-`z` limits exact.
3. **Parsing off the UI thread.** The OSC parser, multipart assembly, Base64 and gunzip are pure. In a Worker (or in Rust beside `echo_strip`), a hostile or merely fast program could not stall the window; only decoded messages would cross back.
4. **One decode pipeline with typed errors.** Failures that throw (atob, gunzip) and failures that return null (parseBody) take different paths today. A single parse, validate, assemble, decode stage with typed reasons would feed both `er` replies and the log the same way.
5. **Per-command key schemas.** A table per command (key, grammar, range, required) checked once at dispatch would give uniform EINVAL replies, and a test could hold it to the RFC's "Keys by command" table.

## Frontend

1. **One disposal convention.** About 349 listener and timer registrations meet 62 removals, through three different styles. A small disposable store per component (as VS Code uses) makes a leak visible in review and teardown testable; a soak already found one (0.8 MB per tab in `pane-header.ts`).
2. **"Latest result wins" for async refreshes.** The stale shell-list race fixed in this review is one case of a pattern: refetches triggered by events, with no ordering. A shared helper would close the whole class.
3. **Diagnostics out of the release bundle.** `repro-split-wheel.ts` and `frame-trace.ts` ship behind runtime flags; a build-time define or a dynamic import would keep them out.

## Rust backend

1. **The rest of the FFI layer.** `platform/win.rs` holds the shared Win32 declarations; the objc helpers, the `windows`-crate `HANDLE` users (`redirection_guard`, `links`, `recycle`) and declarations that take a file's own structs still sit in their modules.
2. **A panic firewall on every callback.** A panic that unwinds into a WebView2, window procedure, GTK or D-Bus callback aborts the app. One `ffi_callback(|| ...)` wrapper (catch_unwind plus a log line), enforced by a lint test like the one for `Command::new`, would contain it.
3. **Named, tracked threads.** About 30 `thread::spawn` sites are never joined. A helper that names each thread and registers it with a shutdown token would let quit and the tests confirm nothing is left running, and would name threads in crash dumps.
4. **No ConPTY handle poking.** `conpty.rs` reads and writes the undocumented layout of an HPCON. It now fails soft, but the robust fix is to own the console lifetime through the bundled OpenConsole's documented interface, or keep the handles from Termpaper's own pipe setup.
5. **Per-platform files.** The large files are split by cohesive parts, but functions that mix `#[cfg]` arms (pty's Killer, session, frame) are not yet one file per platform, and `harness/src-tauri/src/soak/engine.rs` is still 2,668 lines.

## Tests and tooling

1. **`tsc -p .` as a hard gate**, with a test that fails if `tsconfig.json`'s `paths` and `vite/xterm-alias.ts` disagree, or one generated from the other.
2. **Test tiers.** A fast tier (unit, jsdom), a slow tier (subprocess parity, real timers) and the harness, with matching vitest and pytest markers: contributors run the fast tier by default, CI runs all tiers and retries only the slow one.
3. **A worktree cleanup script** that prunes git's worktree list and removes stale agent worktrees safely (unlinking `node_modules` junctions first), since they slow `git status`, lint and indexing.
