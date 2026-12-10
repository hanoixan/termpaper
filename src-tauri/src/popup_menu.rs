//! A native menu at a point of the page (`popup_menu`), for the bar's dropdowns in macOS's full screen
//! (src/native-menu.ts): there the bar lives in the full screen title bar's window (full_screen_bar.rs), and a
//! macOS menu open keeps the menu bar and the title bar down wherever the pointer is.
//!
//! The menu is AppKit's own `NSMenu`, not Tauri's (muda's popup says nothing when it closes without a choice,
//! and its items' events go through the app menu's, edit_menu.rs). `popUpMenuPositioningItem:atLocation:inView:`
//! returns once the menu has closed, the chosen item's action already run, so the answer is exact. Elsewhere
//! than macOS there is no menu: the answer is `None` (the page asks only while the bar is in that window).

use serde::Deserialize;

/// One entry of the menu the page asks for (src/native-menu.ts `MenuItem`).
#[derive(Deserialize, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: Option<String>,
    pub label: Option<String>,
    pub enabled: Option<bool>,
    pub checked: Option<bool>,
    pub separator: Option<bool>,
    pub header: Option<bool>,
    pub submenu: Option<Vec<Item>>,
}

/// What the menu is made of, in order.
#[derive(Debug, Clone, PartialEq)]
pub enum Entry {
    Separator,
    /// Disabled text naming the items after it.
    Header(String),
    Action {
        id: String,
        label: String,
        enabled: bool,
        checked: bool,
    },
    Submenu {
        label: String,
        entries: Vec<Entry>,
    },
}

/// The page's items as the menu's entries: an item with neither a label nor `separator` is dropped, as is an
/// action without an id (it could answer nothing).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn plan(items: &[Item]) -> Vec<Entry> {
    items
        .iter()
        .filter_map(|item| {
            if item.separator == Some(true) {
                return Some(Entry::Separator);
            }
            let label = item.label.clone()?;
            if item.header == Some(true) {
                return Some(Entry::Header(label));
            }
            if let Some(sub) = &item.submenu {
                return Some(Entry::Submenu {
                    label,
                    entries: plan(sub),
                });
            }
            Some(Entry::Action {
                id: item.id.clone()?,
                label,
                enabled: item.enabled.unwrap_or(true),
                checked: item.checked.unwrap_or(false),
            })
        })
        .collect()
}

/// Shows a menu of `items` with its top left at `x`, `y` (points from the page's top left) and answers the
/// chosen item's id, or `None` when it closed without one (and always elsewhere than macOS).
#[tauri::command]
pub async fn popup_menu(
    window: tauri::WebviewWindow,
    items: Vec<Item>,
    x: f64,
    y: f64,
) -> Option<String> {
    #[cfg(target_os = "macos")]
    return mac::popup(&window, plan(&items), x, y).await;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, items, x, y);
        None
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::Entry;
    use objc2::rc::{Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject, ClassBuilder, NSObject, Sel};
    use objc2::{class, msg_send, sel, ClassType};
    use objc2_foundation::{NSPoint, NSRect, NSString};
    use std::cell::RefCell;
    use std::sync::OnceLock;

    thread_local! {
        /// The id of the item chosen in the menu open now (main thread: one menu at a time).
        static CHOSEN: RefCell<Option<String>> = const { RefCell::new(None) };
    }

    /// The items' target: `choose:` records the item's id (its represented object).
    extern "C-unwind" fn choose(_this: &AnyObject, _cmd: Sel, item: *mut AnyObject) {
        if item.is_null() {
            return;
        }
        // SAFETY: AppKit calls this action with the NSMenuItem that was chosen (checked non-null);
        // representedObject is a plain getter returning a borrowed object or nil.
        let id: *mut AnyObject = unsafe { msg_send![item, representedObject] };
        if id.is_null() {
            return;
        }
        // SAFETY: `id` is non-null and alive while the item is (the item retains it).
        let is_string: bool = unsafe { msg_send![id, isKindOfClass: NSString::class()] };
        if !is_string {
            return;
        }
        // SAFETY: `id` is an NSString (checked above) and outlives this borrow.
        let id = unsafe { &*(id as *const NSString) }.to_string();
        CHOSEN.with(|c| *c.borrow_mut() = Some(id));
    }

    fn target_class() -> Option<&'static AnyClass> {
        static CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
        *CLASS.get_or_init(|| {
            let mut builder = ClassBuilder::new(c"TermpaperMenuTarget", NSObject::class())?;
            // SAFETY: `choose`'s signature (receiver, selector, one object) matches the `choose:`
            // selector's type encoding.
            unsafe {
                builder.add_method(sel!(choose:), choose as extern "C-unwind" fn(_, _, _));
            }
            Some(builder.register())
        })
    }

    /// `entries` as an NSMenu whose actions go to `target` (main thread).
    ///
    /// # Safety
    /// On the main thread, with `target` an instance of `target_class` (it answers `choose:`).
    unsafe fn menu(entries: &[Entry], target: &AnyObject) -> Retained<AnyObject> {
        let menu: Retained<AnyObject> = msg_send![class!(NSMenu), new];
        let _: () = msg_send![&*menu, setAutoenablesItems: false];
        let empty = NSString::from_str("");
        for entry in entries {
            let item: Retained<AnyObject> = match entry {
                Entry::Separator => msg_send![class!(NSMenuItem), separatorItem],
                Entry::Header(label) => {
                    let item = new_item(label, None, &empty);
                    let _: () = msg_send![&*item, setEnabled: false];
                    item
                }
                Entry::Action {
                    id,
                    label,
                    enabled,
                    checked,
                } => {
                    let item = new_item(label, Some(sel!(choose:)), &empty);
                    let _: () = msg_send![&*item, setTarget: target];
                    let id = NSString::from_str(id);
                    let _: () = msg_send![&*item, setRepresentedObject: &*id];
                    let _: () = msg_send![&*item, setEnabled: *enabled];
                    let _: () = msg_send![&*item, setState: if *checked { 1isize } else { 0isize }];
                    item
                }
                Entry::Submenu { label, entries } => {
                    let item = new_item(label, None, &empty);
                    let sub = self::menu(entries, target);
                    let _: () = msg_send![&*sub, setTitle: &*NSString::from_str(label)];
                    let _: () = msg_send![&*item, setSubmenu: &*sub];
                    item
                }
            };
            let _: () = msg_send![&*menu, addItem: &*item];
        }
        menu
    }

    /// A new menu item titled `label`, sending `action` (if any).
    ///
    /// # Safety
    /// On the main thread.
    unsafe fn new_item(label: &str, action: Option<Sel>, key: &NSString) -> Retained<AnyObject> {
        let item: Allocated<AnyObject> = msg_send![class!(NSMenuItem), alloc];
        let title = NSString::from_str(label);
        msg_send![item, initWithTitle: &*title, action: action, keyEquivalent: key]
    }

    /// Shows the menu over the window's web view at `x`, `y` (points from its top left), on the main thread,
    /// and answers the chosen item's id once it has closed.
    pub async fn popup(
        window: &tauri::WebviewWindow,
        entries: Vec<Entry>,
        x: f64,
        y: f64,
    ) -> Option<String> {
        if entries.is_empty() || !x.is_finite() || !y.is_finite() {
            return None;
        }
        let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
        let label = window.label().to_string();
        if let Err(e) = window.with_webview(move |webview| {
            let view = webview.inner() as *mut AnyObject;
            let chosen = if view.is_null() {
                None
            } else {
                // SAFETY: `with_webview` runs this on the main thread with the live WKWebView,
                // checked non-null.
                unsafe { show(&entries, &*view, x, y) }
            };
            // The receiver gone (the command dropped): nobody waits for the choice.
            let _ = tx.send(chosen);
        }) {
            crate::applog::warn(&format!(
                "window {label}: the native menu was not shown: {e}"
            ));
            return None;
        }
        rx.await.ok().flatten()
    }

    /// The menu shown at `x`, `y` of `view` (main thread); returns once it has closed.
    ///
    /// # Safety
    /// On the main thread, with `view` a live NSView in a window.
    unsafe fn show(entries: &[Entry], view: &AnyObject, x: f64, y: f64) -> Option<String> {
        let class = target_class()?;
        let target: Retained<AnyObject> = msg_send![class, new];
        let menu = menu(entries, &target);
        let flipped: bool = msg_send![view, isFlipped];
        let bounds: NSRect = msg_send![view, bounds];
        let at = if flipped {
            NSPoint::new(x, y)
        } else {
            NSPoint::new(x, bounds.size.height - y)
        };
        CHOSEN.with(|c| *c.borrow_mut() = None);
        let none: Option<&AnyObject> = None;
        let _: bool =
            msg_send![&*menu, popUpMenuPositioningItem: none, atLocation: at, inView: view];
        let chosen = CHOSEN.with(|c| c.borrow_mut().take());
        drop(target);
        chosen
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn action(id: &str, label: &str) -> Item {
        Item {
            id: Some(id.into()),
            label: Some(label.into()),
            ..Item::default()
        }
    }

    #[test]
    fn plan_keeps_order_and_kinds() {
        let items: Vec<Item> = serde_json::from_str(
            r#"[{"id":"shell:zsh","label":"zsh"},{"separator":true},{"label":"Templates","header":true},
               {"label":"Delete","submenu":[{"id":"delete-template:dev","label":"Template \"dev\""}]}]"#,
        )
        .unwrap();
        assert_eq!(
            plan(&items),
            vec![
                Entry::Action {
                    id: "shell:zsh".into(),
                    label: "zsh".into(),
                    enabled: true,
                    checked: false
                },
                Entry::Separator,
                Entry::Header("Templates".into()),
                Entry::Submenu {
                    label: "Delete".into(),
                    entries: vec![Entry::Action {
                        id: "delete-template:dev".into(),
                        label: "Template \"dev\"".into(),
                        enabled: true,
                        checked: false
                    }]
                },
            ]
        );
    }

    #[test]
    fn plan_drops_items_without_label() {
        assert_eq!(
            plan(&[Item {
                id: Some("x".into()),
                ..Item::default()
            }]),
            vec![]
        );
    }

    #[test]
    fn enabled_false_is_kept() {
        let mut item = action("a", "A");
        item.enabled = Some(false);
        item.checked = Some(true);
        assert_eq!(
            plan(&[item]),
            vec![Entry::Action {
                id: "a".into(),
                label: "A".into(),
                enabled: false,
                checked: true
            }]
        );
    }
}
