# Vendored tao

Upstream: `tao` 0.37.2 as published on crates.io (the version tauri 2.12 uses), copied from the registry unchanged
in its own commit, then patched. Apache-2.0; see `LICENSE`. `src-tauri/Cargo.toml`'s `[patch.crates-io]` puts it in
place of the registry's for every crate that uses tao.

**Release item.** Before release, upstream patch 1 to tao and go back to the registry's tao, or drop it. Moving to
a later tao means copying it here again and replaying the patches.

## Patches

Each patch is told as the **situation** it arises in, the **problem** there, and the **solution** the patch makes.

### 1. The draw queue drained each pass

**Files:** `src/platform_impl/linux/event_loop.rs` (`EventState::DrawQueue`)

**Situation.** On Linux, each GTK `draw` of a window queues the window's id (`draw_tx`), and tao's event loop turns
the ids into `RedrawRequested` events.

**Problem.** The loop took one id a pass, so with windows drawing every frame the queue grew without end. In
Termpaper's soak it held 208,000 ids (1.8 MB) after 36 minutes, growing about 3 MB an hour (heaptrack of the main
process, reference/designs/soak-test.md).

**Solution.** Each pass drains the queue and sends one `RedrawRequested` for each window that drew, in the order
they first drew.

### 2. Upstream's warnings quiet

**Files:** `Cargo.toml` (`[lints.rust.deprecated]`)

**Situation.** Cargo caps the warnings of a crate from the registry, but not those of a path dependency, which the
vendored tao is.

**Problem.** tao's own warnings (glib's deprecated `MainContext::channel`) would print in every build.

**Solution.** `deprecated` is allowed in tao's `[lints.rust]`.
