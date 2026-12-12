//! macOS: the app's menu bar. Tauri's default menus (the app menu, File, Edit, View, Window, Help), with
//! Termpaper's own in them: what the window's own bar offers (its + and [+] lists of shells, templates and
//! presets, its window sets, its gear's Settings, its tabs), so they are there in macOS's full screen too,
//! where the system's menu bar comes down at the top edge in place of Termpaper's bar (src/full-screen.ts).
//!
//! The focused window's page sends what its bar holds (`app_menu_model`, src/app-menu.ts); the menus are made
//! again from it when it changes. An item of Termpaper's chosen tells that window (`APP_MENU_EVENT`, its id),
//! whose page does what its bar's control or bound key does. Its keys are the window's bound keys (Settings >
//! Keyboard) that have Cmd in them: a key with Cmd reaches the page first, which takes it (and the menu then
//! never sees it), so the key shown is the one the page answers, as ever.
//!
//! Cut, Copy and Paste stay AppKit's (`cut:`, `copy:`, `paste:` to the web view, with their Cmd keys): in a
//! text field they do what they always do, and in a pane the page takes their Cmd keys first
//! (src/keys/clipboard-keys.ts, offered to the pane's key page), while a Copy or Paste chosen with the mouse
//! reaches the pane as the engine's copy or paste event, which the pane copies and pastes through Termpaper
//! (src/split-view.ts). AppKit's `selectAll:` would select the text of xterm's hidden textarea, nothing the
//! user sees: Select All (Cmd+A) is an item of the app's, which tells the focused window (`SELECT_ALL_EVENT`),
//! whose page selects all of the field or the pane that has the keyboard (src/main.ts).
//!
//! The menus are made on every platform's build (the tests read them), but only macOS has them: elsewhere
//! the app has no menu and `app_menu_model` does nothing.

use serde::Deserialize;
use std::collections::HashMap;
use std::sync::Mutex;

/// The app's Select All item, by its id.
const SELECT_ALL_ID: &str = "termpaper-select-all";

/// What the focused window is told when Select All is chosen (src/main.ts listens).
const SELECT_ALL_EVENT: &str = "edit-select-all";

/// What a window is told when one of Termpaper's items is chosen, with the item's id (src/app-menu.ts).
const APP_MENU_EVENT: &str = "app-menu";

/// The ids of Termpaper's items: each starts with `tp.` (src/app-menu.ts reads them).
const ACTION: &str = "tp.action.";
const CLOSE_WINDOW_ID: &str = "tp.closeWindow";
/// About Termpaper, in the app menu and in Help: Settings' About section (src/settings-sections/about.ts), not
/// AppKit's panel, so it holds the licenses. Two ids, as a menu's ids are its own; the page takes both.
const ABOUT_ID: &str = "tp.about";
const ABOUT_HELP_ID: &str = "tp.about.help";
const NEW_TAB_SHELL: &str = "tp.newTab.shell.";
const NEW_TAB_TEMPLATE: &str = "tp.newTab.template.";
const NEW_WINDOW_SHELL: &str = "tp.newWindow.shell.";
const NEW_WINDOW_TEMPLATE: &str = "tp.newWindow.template.";
const NEW_WINDOW_PRESET: &str = "tp.newWindow.preset.";
const SET: &str = "tp.set.";
const TAB: &str = "tp.tab.";

/// What a window's bar holds, as its page tells it (src/app-menu.ts `AppMenuModel`).
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Model {
    /// Each action's bound keys (Settings > Keyboard), as the page writes them ("Shift+Cmd+Comma").
    keys: HashMap<String, Vec<String>>,
    shells: Vec<String>,
    templates: Vec<String>,
    presets: Vec<String>,
    sets: Vec<String>,
    current_set: Option<String>,
    tabs: Vec<Tab>,
    active_tab: Option<String>,
}

/// A tab of the bar: its id and the title it shows.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Tab {
    id: String,
    title: String,
}

/// One of macOS's own items (AppKit's, through Tauri's predefined ones).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum System {
    Services,
    Hide,
    HideOthers,
    Quit,
    Undo,
    Redo,
    Cut,
    Copy,
    Paste,
    FullScreen,
    Minimize,
    Zoom,
}

/// An entry of the menus, before it is made.
#[derive(Debug, Clone, PartialEq)]
pub enum Node {
    Item {
        id: String,
        text: String,
        enabled: bool,
        key: Option<String>,
    },
    Check {
        id: String,
        text: String,
        checked: bool,
    },
    Separator,
    Sub {
        id: Option<&'static str>,
        text: String,
        enabled: bool,
        items: Vec<Node>,
    },
    System(System),
}

fn item(
    id: impl Into<String>,
    text: impl Into<String>,
    enabled: bool,
    key: Option<String>,
) -> Node {
    Node::Item {
        id: id.into(),
        text: text.into(),
        enabled,
        key,
    }
}

/// A heading in a list (as the bar's list heads its templates and presets): an item never chosen.
fn heading(text: &str) -> Node {
    item(format!("tp.heading.{text}"), text, false, None)
}

fn sub(text: &str, enabled: bool, items: Vec<Node>) -> Node {
    Node::Sub {
        id: None,
        text: text.into(),
        enabled,
        items,
    }
}

/// The key shown for `action`: its first bound key with Cmd in it. A key without Cmd is not given to the
/// menu: the menu might take it before the page, which answers it as its own.
fn key_of(model: &Model, action: &str) -> Option<String> {
    model
        .keys
        .get(action)?
        .iter()
        .find(|chord| chord.split('+').any(|part| part == "Cmd"))
        .cloned()
}

/// An item that does a bound action, as its key does (src/app-actions.ts).
fn action(model: &Model, id: &str, text: &str, enabled: bool) -> Node {
    item(format!("{ACTION}{id}"), text, enabled, key_of(model, id))
}

/// The menus: Tauri's default ones, with Termpaper's own in them.
pub fn tree(model: &Model, app_name: &str) -> Vec<Node> {
    use System as S;
    let shells = |prefix: &str| -> Vec<Node> {
        model
            .shells
            .iter()
            .map(|name| item(format!("{prefix}{name}"), name.as_str(), true, None))
            .collect()
    };
    let saved = |items: &mut Vec<Node>, title: &str, prefix: &str, names: &[String]| {
        if names.is_empty() {
            return;
        }
        items.push(Node::Separator);
        items.push(heading(title));
        items.extend(
            names
                .iter()
                .map(|name| item(format!("{prefix}{name}"), name.as_str(), true, None)),
        );
    };
    // The + list: the shells, then the templates; [+]'s has the presets too (after its templates).
    let mut new_tab = shells(NEW_TAB_SHELL);
    saved(
        &mut new_tab,
        "Templates",
        NEW_TAB_TEMPLATE,
        &model.templates,
    );
    let mut new_window = shells(NEW_WINDOW_SHELL);
    saved(
        &mut new_window,
        "Templates",
        NEW_WINDOW_TEMPLATE,
        &model.templates,
    );
    saved(
        &mut new_window,
        "Presets",
        NEW_WINDOW_PRESET,
        &model.presets,
    );
    let sets: Vec<Node> = model
        .sets
        .iter()
        .map(|name| Node::Check {
            id: format!("{SET}{name}"),
            text: name.clone(),
            checked: model.current_set.as_deref() == Some(name.as_str()),
        })
        .collect();
    let has_tabs = !model.tabs.is_empty();
    let several = model.tabs.len() > 1;
    let mut window = vec![
        Node::System(S::Minimize),
        Node::System(S::Zoom),
        Node::Separator,
        action(model, "nextTab", "Next Tab", several),
        action(model, "previousTab", "Previous Tab", several),
    ];
    if has_tabs {
        window.push(Node::Separator);
        window.extend(model.tabs.iter().map(|tab| Node::Check {
            id: format!("{TAB}{}", tab.id),
            text: if tab.title.trim().is_empty() {
                "Tab".into()
            } else {
                tab.title.clone()
            },
            checked: model.active_tab.as_deref() == Some(tab.id.as_str()),
        }));
    }
    vec![
        sub(
            app_name,
            true,
            vec![
                item(ABOUT_ID, format!("About {app_name}"), true, None),
                Node::Separator,
                action(model, "openSettings", "Settings\u{2026}", true),
                Node::Separator,
                Node::System(S::Services),
                Node::Separator,
                Node::System(S::Hide),
                Node::System(S::HideOthers),
                Node::Separator,
                Node::System(S::Quit),
            ],
        ),
        sub(
            "File",
            true,
            vec![
                action(model, "newTab", "New Tab", true),
                sub("New Tab With", !new_tab.is_empty(), new_tab),
                action(model, "newWindow", "New Window", true),
                sub("New Window With", !new_window.is_empty(), new_window),
                Node::Separator,
                action(model, "openWindowSets", "Window Sets\u{2026}", true),
                sub("Load Window Set", !sets.is_empty(), sets),
                Node::Separator,
                action(model, "closeTab", "Close Tab", has_tabs),
                item(
                    CLOSE_WINDOW_ID,
                    "Close Window",
                    true,
                    Some("Shift+Cmd+W".into()),
                ),
            ],
        ),
        sub(
            "Edit",
            true,
            vec![
                Node::System(S::Undo),
                Node::System(S::Redo),
                Node::Separator,
                Node::System(S::Cut),
                Node::System(S::Copy),
                Node::System(S::Paste),
                item(SELECT_ALL_ID, "Select All", true, Some("Cmd+A".into())),
            ],
        ),
        sub("View", true, vec![Node::System(S::FullScreen)]),
        Node::Sub {
            id: Some(tauri::menu::WINDOW_SUBMENU_ID),
            text: "Window".into(),
            enabled: true,
            items: window,
        },
        Node::Sub {
            id: Some(tauri::menu::HELP_SUBMENU_ID),
            text: "Help".into(),
            enabled: true,
            items: vec![item(ABOUT_HELP_ID, format!("About {app_name}"), true, None)],
        },
    ]
}

/// The menus shown now: the model they were made from, the window it came from, and each item's key.
struct Shown {
    model: Model,
    owner: Option<String>,
    keys: HashMap<String, String>,
}

static SHOWN: Mutex<Option<Shown>> = Mutex::new(None);

fn shown() -> std::sync::MutexGuard<'static, Option<Shown>> {
    SHOWN.lock().unwrap_or_else(crate::applog::recovered)
}

/// Makes the menus of `nodes`, noting each item's key in `keys`.
fn make<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    nodes: &[Node],
    keys: &mut HashMap<String, String>,
) -> tauri::Result<Vec<tauri::menu::MenuItemKind<R>>> {
    use tauri::menu::{
        CheckMenuItem, IsMenuItem, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu,
    };
    let mut made = Vec::with_capacity(nodes.len());
    for node in nodes {
        made.push(match node {
            Node::Item {
                id,
                text,
                enabled,
                key,
            } => {
                if let Some(key) = key {
                    keys.insert(id.clone(), key.clone());
                }
                MenuItemKind::MenuItem(MenuItem::with_id(app, id, text, *enabled, key.as_deref())?)
            }
            Node::Check { id, text, checked } => MenuItemKind::Check(CheckMenuItem::with_id(
                app,
                id,
                text,
                true,
                *checked,
                None::<&str>,
            )?),
            Node::Separator => MenuItemKind::Predefined(PredefinedMenuItem::separator(app)?),
            Node::Sub {
                id,
                text,
                enabled,
                items,
            } => {
                let children = make(app, items, keys)?;
                let refs: Vec<&dyn IsMenuItem<R>> =
                    children.iter().map(|c| c as &dyn IsMenuItem<R>).collect();
                MenuItemKind::Submenu(match id {
                    Some(id) => Submenu::with_id_and_items(app, *id, text, *enabled, &refs)?,
                    None => Submenu::with_items(app, text, *enabled, &refs)?,
                })
            }
            Node::System(system) => MenuItemKind::Predefined(predefined(app, *system)?),
        });
    }
    Ok(made)
}

fn predefined<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    system: System,
) -> tauri::Result<tauri::menu::PredefinedMenuItem<R>> {
    use tauri::menu::PredefinedMenuItem as P;
    Ok(match system {
        System::Services => P::services(app, None)?,
        System::Hide => P::hide(app, None)?,
        System::HideOthers => P::hide_others(app, None)?,
        System::Quit => P::quit(app, None)?,
        System::Undo => P::undo(app, None)?,
        System::Redo => P::redo(app, None)?,
        System::Cut => P::cut(app, None)?,
        System::Copy => P::copy(app, None)?,
        System::Paste => P::paste(app, None)?,
        System::FullScreen => P::fullscreen(app, None)?,
        System::Minimize => P::minimize(app, None)?,
        System::Zoom => P::maximize(app, None)?,
    })
}

/// The menu bar of `model` (its items' keys noted in `keys`).
fn menu_of<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    model: &Model,
    keys: &mut HashMap<String, String>,
) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{IsMenuItem, Menu};
    let made = make(app, &tree(model, &app.package_info().name), keys)?;
    let refs: Vec<&dyn IsMenuItem<R>> = made.iter().map(|c| c as &dyn IsMenuItem<R>).collect();
    Menu::with_items(app, &refs)
}

/// The menu bar at start: Termpaper's lists empty until the first window's page sends what its bar holds.
pub fn menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    let mut keys = HashMap::new();
    let menu = menu_of(app, &Model::default(), &mut keys)?;
    *shown() = Some(Shown {
        model: Model::default(),
        owner: None,
        keys,
    });
    Ok(menu)
}

/// Makes the menus again from `model` (from window `owner`), unless they show it already.
fn show<R: tauri::Runtime>(app: &tauri::AppHandle<R>, model: Model, owner: &str, again: bool) {
    {
        let shown = shown();
        if !again
            && shown
                .as_ref()
                .is_some_and(|s| s.model == model && s.owner.as_deref() == Some(owner))
        {
            return;
        }
    }
    let mut keys = HashMap::new();
    match menu_of(app, &model, &mut keys).and_then(|menu| app.set_menu(menu)) {
        Ok(_) => {
            *shown() = Some(Shown {
                model,
                owner: Some(owner.to_string()),
                keys,
            })
        }
        Err(e) => crate::applog::warn(&format!("app menu: not made again: {e}")),
    }
}

/// What window `window`'s bar holds (src/app-menu.ts), sent as it changes and as the window takes the focus.
/// The menus follow the window with the focus (or, none having it, the last to send). Only macOS has them.
#[tauri::command]
pub fn app_menu_model(app: tauri::AppHandle, window: tauri::WebviewWindow, model: Model) {
    use tauri::Manager;
    if app.menu().is_none() {
        return;
    }
    let focused = window.is_focused().unwrap_or(false);
    let any_focused = app
        .webview_windows()
        .values()
        .any(|w| w.is_focused().unwrap_or(false));
    if focused || !any_focused {
        show(&app, model, window.label(), false);
    }
}

/// The menu bar as made: each menu's items, their text, whether enabled or ticked, and their keys (the dev
/// harness's `app.menu`). Null where the app has no menu.
pub fn describe<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> serde_json::Value {
    use serde_json::{json, Value};
    use tauri::menu::MenuItemKind;
    let keys = shown().as_ref().map(|s| s.keys.clone()).unwrap_or_default();
    fn walk<R: tauri::Runtime>(
        items: Vec<MenuItemKind<R>>,
        keys: &HashMap<String, String>,
    ) -> Value {
        Value::Array(
            items
                .into_iter()
                .map(|kind| match kind {
                    MenuItemKind::Submenu(s) => json!({
                        "kind": "submenu",
                        "text": s.text().unwrap_or_default(),
                        "enabled": s.is_enabled().unwrap_or(false),
                        "items": walk(s.items().unwrap_or_default(), keys),
                    }),
                    MenuItemKind::MenuItem(i) => json!({
                        "kind": "item",
                        "id": i.id().as_ref(),
                        "text": i.text().unwrap_or_default(),
                        "enabled": i.is_enabled().unwrap_or(false),
                        "key": keys.get(i.id().as_ref()),
                    }),
                    MenuItemKind::Check(c) => json!({
                        "kind": "check",
                        "id": c.id().as_ref(),
                        "text": c.text().unwrap_or_default(),
                        "enabled": c.is_enabled().unwrap_or(false),
                        "checked": c.is_checked().unwrap_or(false),
                    }),
                    MenuItemKind::Predefined(p) => json!({
                        "kind": "system",
                        "text": p.text().unwrap_or_default(),
                    }),
                    MenuItemKind::Icon(i) => json!({
                        "kind": "item",
                        "id": i.id().as_ref(),
                        "text": i.text().unwrap_or_default(),
                    }),
                })
                .collect(),
        )
    }
    let owner = shown().as_ref().and_then(|s| s.owner.clone());
    match app.menu() {
        Some(menu) => {
            json!({ "owner": owner, "menus": walk(menu.items().unwrap_or_default(), &keys) })
        }
        None => json!({ "owner": null, "menus": null }),
    }
}

/// The menus' items, as `describe` gives them (src/dev-harness/bridge.ts compares them with the bar).
#[tauri::command]
pub fn app_menu_items(app: tauri::AppHandle) -> serde_json::Value {
    describe(&app)
}

/// A menu item chosen. Select All tells the focused window, whose page selects (src/main.ts); one of
/// Termpaper's tells the window whose bar the menus show (src/app-menu.ts).
pub fn chosen<R: tauri::Runtime>(app: &tauri::AppHandle<R>, event: tauri::menu::MenuEvent) {
    choose(app, event.id().as_ref());
}

/// Item `id` chosen (`chosen`, and the dev harness's `app.menuChoose`): whether it was one of the app's.
pub fn choose<R: tauri::Runtime>(app: &tauri::AppHandle<R>, id: &str) -> bool {
    use tauri::{Emitter, Manager};
    let focused = || {
        app.webview_windows()
            .into_values()
            .find(|w| w.is_focused().unwrap_or(false))
    };
    if id == SELECT_ALL_ID {
        if let Some(window) = focused() {
            if let Err(e) = window.emit_to(window.label(), SELECT_ALL_EVENT, ()) {
                crate::applog::warn(&format!("Select All: the window was not told: {e}"));
            }
        }
        return true;
    }
    if !id.starts_with("tp.") {
        return false;
    }
    let (owner, model) = match shown().as_ref() {
        Some(s) => (s.owner.clone(), s.model.clone()),
        None => (None, Model::default()),
    };
    let window = owner
        .and_then(|label| app.get_webview_window(&label))
        .or_else(focused);
    let Some(window) = window else {
        return false;
    };
    // AppKit ticks or unticks a check item as it is chosen: the tabs' and sets' ticks are the model's.
    if id.starts_with(TAB) || id.starts_with(SET) {
        show(app, model, window.label(), true);
    }
    if let Err(e) = window.emit_to(window.label(), APP_MENU_EVENT, id) {
        crate::applog::warn(&format!("app menu: the window was not told: {e}"));
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(nodes: &[Node]) -> Vec<String> {
        nodes
            .iter()
            .map(|n| match n {
                Node::Item { text, .. } | Node::Check { text, .. } | Node::Sub { text, .. } => {
                    text.clone()
                }
                Node::Separator => "-".into(),
                Node::System(s) => format!("{s:?}"),
            })
            .collect()
    }

    fn menu<'a>(nodes: &'a [Node], name: &str) -> &'a [Node] {
        nodes
            .iter()
            .find_map(|n| match n {
                Node::Sub { text, items, .. } if text == name => Some(items.as_slice()),
                _ => None,
            })
            .unwrap_or_else(|| panic!("no menu {name}"))
    }

    fn model() -> Model {
        Model {
            keys: [
                ("newTab".to_string(), vec!["Cmd+T".to_string()]),
                ("nextTab".to_string(), vec!["Ctrl+Tab".to_string()]),
                (
                    "openSettings".to_string(),
                    vec!["Ctrl+X".to_string(), "Cmd+Comma".to_string()],
                ),
            ]
            .into_iter()
            .collect(),
            shells: vec!["zsh".into(), "bash".into()],
            templates: vec!["dev".into()],
            presets: vec!["work".into()],
            sets: vec!["a".into(), "b".into()],
            current_set: Some("b".into()),
            tabs: vec![
                Tab {
                    id: "t1".into(),
                    title: "one".into(),
                },
                Tab {
                    id: "t2".into(),
                    title: " ".into(),
                },
            ],
            active_tab: Some("t2".into()),
        }
    }

    #[test]
    fn the_menus_are_tauris_default_ones_in_order() {
        let tree = tree(&Model::default(), "Termpaper");
        assert_eq!(
            texts(&tree),
            ["Termpaper", "File", "Edit", "View", "Window", "Help"]
        );
    }

    #[test]
    fn about_opens_termpapers_own_in_the_app_menu_and_help() {
        let tree = tree(&Model::default(), "Termpaper");
        let ids = |menu: &[Node]| -> Vec<String> {
            menu.iter()
                .filter_map(|n| match n {
                    Node::Item { id, text, .. } if text == "About Termpaper" => Some(id.clone()),
                    _ => None,
                })
                .collect()
        };
        assert_eq!(ids(menu(&tree, "Termpaper")), [ABOUT_ID]);
        assert_eq!(ids(menu(&tree, "Help")), [ABOUT_HELP_ID]);
    }

    #[test]
    fn the_new_lists_follow_the_bars() {
        let tree = tree(&model(), "Termpaper");
        let file = menu(&tree, "File");
        assert_eq!(
            texts(menu(file, "New Tab With")),
            ["zsh", "bash", "-", "Templates", "dev"]
        );
        assert_eq!(
            texts(menu(file, "New Window With")),
            [
                "zsh",
                "bash",
                "-",
                "Templates",
                "dev",
                "-",
                "Presets",
                "work"
            ]
        );
        let ids: Vec<_> = menu(file, "New Window With")
            .iter()
            .filter_map(|n| match n {
                Node::Item {
                    id, enabled: true, ..
                } => Some(id.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(
            ids,
            [
                "tp.newWindow.shell.zsh",
                "tp.newWindow.shell.bash",
                "tp.newWindow.template.dev",
                "tp.newWindow.preset.work"
            ]
        );
    }

    #[test]
    fn tabs_and_sets_are_ticked_as_the_window_has_them() {
        let tree = tree(&model(), "Termpaper");
        let window = menu(&tree, "Window");
        assert_eq!(
            window[window.len() - 2..],
            [
                Node::Check {
                    id: "tp.tab.t1".into(),
                    text: "one".into(),
                    checked: false
                },
                Node::Check {
                    id: "tp.tab.t2".into(),
                    text: "Tab".into(),
                    checked: true
                },
            ]
        );
        let sets = menu(menu(&tree, "File"), "Load Window Set");
        assert!(matches!(&sets[1], Node::Check { checked: true, text, .. } if text == "b"));
    }

    #[test]
    fn only_keys_with_cmd_are_shown() {
        let m = model();
        assert_eq!(key_of(&m, "newTab").as_deref(), Some("Cmd+T"));
        assert_eq!(key_of(&m, "openSettings").as_deref(), Some("Cmd+Comma"));
        assert_eq!(key_of(&m, "nextTab"), None);
        assert_eq!(key_of(&m, "closeTab"), None);
    }

    #[test]
    fn with_no_tabs_close_tab_and_the_tab_keys_are_off() {
        let tree = tree(&Model::default(), "Termpaper");
        let file = menu(&tree, "File");
        assert!(file
            .iter()
            .any(|n| matches!(n, Node::Item { text, enabled: false, .. } if text == "Close Tab")));
        assert!(file.iter().any(
            |n| matches!(n, Node::Sub { text, enabled: false, .. } if text == "New Tab With")
        ));
        let window = menu(&tree, "Window");
        assert!(window
            .iter()
            .any(|n| matches!(n, Node::Item { text, enabled: false, .. } if text == "Next Tab")));
    }
}
