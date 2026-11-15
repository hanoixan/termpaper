# Vendored tao

Upstream: `tao` 0.37.2 as published on crates.io (the version tauri 2.12 uses), copied from the registry unchanged
in its own commit, then patched. Apache-2.0; see `LICENSE`. `src-tauri/Cargo.toml`'s `[patch.crates-io]` puts it in
place of the registry's for every crate that uses tao.

**Release item.** Before release, upstream patch 1 to tao and go back to the registry's tao, or drop it. Moving to
a later tao means copying it here again and replaying the patches.

| # | Patch | Files | Purpose |
|---|---|---|---|
| 1 | The draw queue drained each pass | `src/platform_impl/linux/event_loop.rs` (`EventState::DrawQueue`) | Linux: each GTK `draw` of a window queues its id (`draw_tx`), and the loop took one id a pass, so with windows drawing every frame the queue grew without end: in Termpaper's soak, 208,000 ids (1.8 MB) held after 36 minutes, growing about 3 MB an hour (heaptrack of the main process, reference/designs/soak-test.md). Each pass now drains the queue and sends one `RedrawRequested` for each window that drew, in the order they first drew |
| 2 | Upstream's warnings quiet | `Cargo.toml` (`[lints.rust.deprecated]`) | As a path dependency, tao's own warnings (glib's deprecated `MainContext::channel`) would print in every build; a registry crate's are capped |
