//! macOS: the app's menu bar, Tauri's default one (the app menu, File, Edit, View, Window, Help) with the Edit
//! menu's Select All made the app's own. Cut, Copy and Paste stay AppKit's (`cut:`, `copy:`, `paste:` to the
//! web view, with their Cmd keys): in a text field they do what they always do, and in a pane the page takes
//! their Cmd keys first (src/keys/clipboard-keys.ts, offered to the pane's key page), while a Copy or Paste
//! chosen with the mouse reaches the pane as the engine's copy or paste event, which the pane copies and pastes
//! through Termpaper (src/split-view.ts). AppKit's `selectAll:` would select the text of xterm's hidden
//! textarea, nothing the user sees: Select All (Cmd+A) is an item of the app's, which tells the focused window
//! (`SELECT_ALL_EVENT`), whose page selects all of the field or the pane that has the keyboard (src/main.ts).

/// The app's Select All item, by its id.
const SELECT_ALL_ID: &str = "termpaper-select-all";

/// What the focused window is told when Select All is chosen (src/main.ts listens).
const SELECT_ALL_EVENT: &str = "edit-select-all";

/// The menu bar: Tauri's default (tauri::menu::Menu::default), its Edit menu's Select All the app's.
pub fn menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
    let pkg = app.package_info();
    let config = app.config();
    let about = AboutMetadata {
        name: Some(pkg.name.clone()),
        version: Some(pkg.version.to_string()),
        copyright: config.bundle.copyright.clone(),
        authors: config.bundle.publisher.clone().map(|p| vec![p]),
        ..Default::default()
    };
    let select_all = MenuItem::with_id(app, SELECT_ALL_ID, "Select All", true, Some("Cmd+A"))?;
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                pkg.name.clone(),
                true,
                &[
                    &PredefinedMenuItem::about(app, None, Some(about))?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::services(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::hide(app, None)?,
                    &PredefinedMenuItem::hide_others(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::quit(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "File",
                true,
                &[&PredefinedMenuItem::close_window(app, None)?],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &PredefinedMenuItem::undo(app, None)?,
                    &PredefinedMenuItem::redo(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::cut(app, None)?,
                    &PredefinedMenuItem::copy(app, None)?,
                    &PredefinedMenuItem::paste(app, None)?,
                    &select_all,
                ],
            )?,
            &Submenu::with_items(
                app,
                "View",
                true,
                &[&PredefinedMenuItem::fullscreen(app, None)?],
            )?,
            &Submenu::with_id_and_items(
                app,
                tauri::menu::WINDOW_SUBMENU_ID,
                "Window",
                true,
                &[
                    &PredefinedMenuItem::minimize(app, None)?,
                    &PredefinedMenuItem::maximize(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::close_window(app, None)?,
                ],
            )?,
            &Submenu::with_id_and_items(app, tauri::menu::HELP_SUBMENU_ID, "Help", true, &[])?,
        ],
    )
}

/// A menu item chosen: Select All tells the focused window, whose page selects (src/main.ts).
pub fn chosen<R: tauri::Runtime>(app: &tauri::AppHandle<R>, event: tauri::menu::MenuEvent) {
    use tauri::{Emitter, Manager};
    if event.id().as_ref() != SELECT_ALL_ID {
        return;
    }
    let focused = app
        .webview_windows()
        .into_values()
        .find(|w| w.is_focused().unwrap_or(false));
    if let Some(window) = focused {
        if let Err(e) = window.emit_to(window.label(), SELECT_ALL_EVENT, ()) {
            crate::applog::warn(&format!("Select All: the window was not told: {e}"));
        }
    }
}
