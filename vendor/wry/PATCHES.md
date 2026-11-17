# Vendored wry

Upstream: `wry` 0.57.2 as published on crates.io (the version tauri 2.12's `tauri-runtime-wry` uses), copied from the
registry unchanged in its own commit, then patched. Apache-2.0 or MIT; see `LICENSE-APACHE` and `LICENSE-MIT`.
`src-tauri/Cargo.toml`'s `[patch.crates-io]` puts it in place of the registry's for every crate that uses wry.

**Release item.** Before release, upstream patch 1 to wry, which would make wry's own memory-pressure option, and go
back to the registry's wry. Or drop the patch if WebKitGTK's defaults are judged enough. Moving to a later wry means
copying it here again and replaying the patches.

| # | Patch | Files | Purpose |
|---|---|---|---|
| 1 | Memory pressure for the web processes | `src/webkitgtk/web_context.rs` (`MemoryPressure`, `set_web_process_memory_pressure`, `with_memory_pressure`, both constructors), `src/webkitgtk/mod.rs`, `src/lib.rs` | `wry::set_web_process_memory_pressure` sets WebKit's memory-pressure settings (`webkit_memory_pressure_settings`: limit, conservative, strict and kill thresholds, poll interval) for every `WebKitWebContext` wry makes from then on, as its construct-only `memory-pressure-settings`. WebKitGTK has no other way to set them for the web processes: `webkit_website_data_manager_set_memory_pressure_settings` is the network process's, and no environment variable reaches them. The ephemeral context is now made through the builder too (`WebsiteDataManager::new_ephemeral()`, as `webkit_web_context_new_ephemeral` does), so it gets them as well. Termpaper's values and why: `src-tauri/src/backend.rs` (`MEMORY_PRESSURE`) and reference/designs/soak-test.md |
| 2 | Upstream's warnings quiet | `Cargo.toml` (`[lints.rust]`) | As a path dependency, wry's own warnings (deprecated `run_javascript`, a `cfg` value) would print in every build; a registry crate's are capped. `deprecated` and `unexpected_cfgs` are allowed |
