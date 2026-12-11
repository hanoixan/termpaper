# Vendored wry

Upstream: `wry` 0.57.2 as published on crates.io (the version tauri 2.12's `tauri-runtime-wry` uses), copied from the
registry unchanged in its own commit, then patched. Apache-2.0 or MIT; see `LICENSE-APACHE` and `LICENSE-MIT`.
`src-tauri/Cargo.toml`'s `[patch.crates-io]` puts it in place of the registry's for every crate that uses wry.

**Release item.** Before release, upstream patch 1 to wry, which would make wry's own memory-pressure option, and go
back to the registry's wry. Or drop the patch if WebKitGTK's defaults are judged enough. Moving to a later wry means
copying it here again and replaying the patches.

## Patches

Each patch is told as the **situation** it arises in, the **problem** there, and the **solution** the patch makes.

### 1. Memory pressure for the web processes

**Files:** `src/webkitgtk/web_context.rs` (`MemoryPressure`, `set_web_process_memory_pressure`,
`with_memory_pressure`, both constructors), `src/webkitgtk/mod.rs`, `src/lib.rs`

**Situation.** WebKit's web processes let go of their caches, and at last end, by memory-pressure settings
(`webkit_memory_pressure_settings`: limit, conservative, strict and kill thresholds, poll interval). Termpaper wants
values of its own on Linux; which, and why: `src-tauri/src/backend.rs` (`MEMORY_PRESSURE`) and
reference/designs/soak-test.md.

**Problem.** WebKitGTK takes them for the web processes only as a construct-only property of the `WebKitWebContext`
(`memory-pressure-settings`), and wry, which makes the context, has no option for it.
`webkit_website_data_manager_set_memory_pressure_settings` is the network process's, and no environment variable
reaches the web processes.

**Solution.** `wry::set_web_process_memory_pressure` sets them for every `WebKitWebContext` wry makes from then on.
The ephemeral context is now made through the builder too (`WebsiteDataManager::new_ephemeral()`, as
`webkit_web_context_new_ephemeral` does), so it gets them as well.

### 2. Upstream's warnings quiet

**Files:** `Cargo.toml` (`[lints.rust]`)

**Situation.** Cargo caps the warnings of a crate from the registry, but not those of a path dependency, which the
vendored wry is.

**Problem.** wry's own warnings (deprecated `run_javascript`, a `cfg` value) would print in every build.

**Solution.** `deprecated` and `unexpected_cfgs` are allowed in wry's `[lints.rust]`.
