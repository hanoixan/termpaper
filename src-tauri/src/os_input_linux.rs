//! os_input.rs on Linux: GDK events given to GTK's own dispatch at the web view (see there).

use super::{Mods, Mouse};
use gtk::gdk;
use gtk::glib::translate::{ToGlibPtr, ToGlibPtrMut};
use gtk::prelude::*;
use serde_json::{json, Value};
use std::sync::mpsc;
use std::time::Duration;

/// A key's GDK keyval, from the harness's name (a KeyboardEvent key).
fn keyval_of(key: &str) -> Result<u32, String> {
    let named: &[(&str, &str)] = &[
        ("Enter", "Return"),
        ("Escape", "Escape"),
        ("Tab", "Tab"),
        ("Backspace", "BackSpace"),
        (" ", "space"),
        ("Space", "space"),
        ("Insert", "Insert"),
        ("Delete", "Delete"),
        ("Home", "Home"),
        ("End", "End"),
        ("PageUp", "Page_Up"),
        ("PageDown", "Page_Down"),
        ("ArrowLeft", "Left"),
        ("ArrowUp", "Up"),
        ("ArrowRight", "Right"),
        ("ArrowDown", "Down"),
        ("ContextMenu", "Menu"),
        ("NumpadAdd", "KP_Add"),
        ("NumpadSubtract", "KP_Subtract"),
        ("Numpad0", "KP_0"),
        ("Shift", "Shift_L"),
        ("Control", "Control_L"),
        ("Alt", "Alt_L"),
    ];
    let name = named
        .iter()
        .find(|(n, _)| *n == key)
        .map(|(_, g)| (*g).to_string())
        .or_else(|| {
            key.strip_prefix('F')
                .and_then(|n| n.parse::<u8>().ok())
                .filter(|n| (1..=24).contains(n))
                .map(|_| key.to_string())
        });
    if let Some(name) = name {
        let v = *gdk::keys::Key::from_name(name.as_str());
        if v != 0 && v != 0x00ff_ffff {
            return Ok(v);
        }
    }
    let mut chars = key.chars();
    if let (Some(c), None) = (chars.next(), chars.next()) {
        return Ok(*gdk::keys::Key::from_unicode(c));
    }
    Err(format!("no key {key:?}"))
}

fn state_of(m: Mods) -> gdk::ModifierType {
    let mut s = gdk::ModifierType::empty();
    if m.ctrl {
        s |= gdk::ModifierType::CONTROL_MASK;
    }
    if m.shift {
        s |= gdk::ModifierType::SHIFT_MASK;
    }
    if m.alt {
        s |= gdk::ModifierType::MOD1_MASK;
    }
    if m.meta {
        s |= gdk::ModifierType::SUPER_MASK | gdk::ModifierType::MOD4_MASK;
    }
    s
}

/// One key event, as GDK delivers the display's: to the toplevel's GDK window, whose GtkWindow hands it
/// to its focus widget.
fn key_event(window: &gdk::Window, keyval: u32, state: gdk::ModifierType, press: bool) {
    let display = window.display();
    let entry = gdk::Keymap::for_display(&display).and_then(|k| {
        k.entries_for_keyval(keyval)
            .into_iter()
            .min_by_key(|k| (k.group(), k.level()))
    });
    let device = display.default_seat().and_then(|s| s.keyboard());
    let ty = if press {
        gdk::EventType::KeyPress
    } else {
        gdk::EventType::KeyRelease
    };
    let mut event = gdk::Event::new(ty);
    // SAFETY: `event` was made as a key event, so its GdkEvent union holds a GdkEventKey; the window
    // reference given to it (to_glib_full) is the event's to release when it is freed.
    unsafe {
        let raw: *mut gdk::ffi::GdkEvent = event.to_glib_none_mut().0;
        let k = raw as *mut gdk::ffi::GdkEventKey;
        (*k).window = window.to_glib_full();
        (*k).send_event = 1;
        (*k).time = gdk::ffi::GDK_CURRENT_TIME as u32;
        (*k).state = state.bits();
        (*k).keyval = keyval;
        if let Some(e) = &entry {
            (*k).hardware_keycode = e.keycode() as u16;
            (*k).group = e.group() as u8;
        }
        if let Some(d) = &device {
            gdk::ffi::gdk_event_set_device(raw, d.to_glib_none().0);
        }
        gtk::ffi::gtk_main_do_event(raw);
    }
}

/// The toplevel told it has the keyboard focus, as the display tells it (`focusIn`): GTK's own idea of the
/// focus, not the desktop's, which no window takes.
fn focus_in(window: &gdk::Window) {
    let mut event = gdk::Event::new(gdk::EventType::FocusChange);
    // SAFETY: `event` was made as FocusChange, so its union holds a GdkEventFocus; the window reference
    // given to it is the event's to release, and the device pointer is borrowed for the call only.
    unsafe {
        let raw: *mut gdk::ffi::GdkEvent = event.to_glib_none_mut().0;
        let f = raw as *mut gdk::ffi::GdkEventFocus;
        (*f).window = window.to_glib_full();
        (*f).send_event = 1;
        (*f).in_ = 1;
        if let Some(d) = window.display().default_seat().and_then(|s| s.keyboard()) {
            gdk::ffi::gdk_event_set_device(raw, d.to_glib_none().0);
        }
        gtk::ffi::gtk_main_do_event(raw);
    }
}

/// `f` with the window's web view, on GTK's main thread; then a moment for what it set off.
fn on_view(
    window: &tauri::WebviewWindow,
    f: impl FnOnce(&webkit2gtk::WebView) + Send + 'static,
) -> Result<(), String> {
    let (tx, rx) = mpsc::channel();
    window
        .with_webview(move |wv| {
            f(&wv.inner());
            // The receiver gone (timed out): nobody waits for it.
            let _ = tx.send(());
        })
        .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(5))
        .map_err(|_| "the main thread did not answer".to_string())?;
    std::thread::sleep(Duration::from_millis(30));
    Ok(())
}

fn toplevel(view: &webkit2gtk::WebView) -> Option<gdk::Window> {
    view.toplevel().and_then(|t| t.window())
}

fn key_at(
    window: &tauri::WebviewWindow,
    keyval: u32,
    state: gdk::ModifierType,
    press: bool,
) -> Result<(), String> {
    on_view(window, move |view| {
        if let Some(w) = toplevel(view) {
            key_event(&w, keyval, state, press);
        }
    })
}

/// Key `key` pressed and released, with its modifiers' presses and releases around it.
pub fn key(window: &tauri::WebviewWindow, params: &Value) -> Result<Value, String> {
    let name = params["key"]
        .as_str()
        .ok_or("os.key needs a key")?
        .to_string();
    let keyval = keyval_of(&name)?;
    let mods = Mods::of(params);
    let repeat = params["repeat"].as_u64().unwrap_or(1).clamp(1, 50);
    let hold = params["holdMs"].as_u64().unwrap_or(0).min(5000);
    if params["focusIn"].as_bool().unwrap_or(false) {
        on_view(window, |view| {
            if let Some(w) = toplevel(view) {
                focus_in(&w);
            }
        })?;
    }
    // Each modifier's press comes with the state before it, its release with the state that held it.
    let order: Vec<(u32, Mods)> = [
        (
            mods.ctrl,
            0xffe3u32,
            Mods {
                ctrl: true,
                ..Mods::default()
            },
        ),
        (
            mods.shift,
            0xffe1,
            Mods {
                shift: true,
                ..Mods::default()
            },
        ),
        (
            mods.alt,
            0xffe9,
            Mods {
                alt: true,
                ..Mods::default()
            },
        ),
        (
            mods.meta,
            0xffeb,
            Mods {
                meta: true,
                ..Mods::default()
            },
        ),
    ]
    .into_iter()
    .filter(|(on, _, _)| *on)
    .map(|(_, kv, m)| (kv, m))
    .collect();
    let mut held = Mods::default();
    let mut states = Vec::new();
    for (kv, m) in &order {
        key_at(window, *kv, state_of(held), true)?;
        held = Mods {
            ctrl: held.ctrl || m.ctrl,
            shift: held.shift || m.shift,
            alt: held.alt || m.alt,
            meta: held.meta || m.meta,
            alt_gr: false,
        };
        states.push(held);
    }
    let all = state_of(mods);
    for _ in 0..repeat {
        key_at(window, keyval, all, true)?;
    }
    std::thread::sleep(Duration::from_millis(hold));
    key_at(window, keyval, all, false)?;
    for (i, (kv, _)) in order.iter().enumerate().rev() {
        key_at(window, *kv, state_of(states[i]), false)?;
    }
    Ok(json!({ "key": name, "keyval": keyval, "target": "gtk_main_do_event" }))
}

#[derive(Clone, Copy)]
enum Ev {
    Motion,
    Press,
    Double,
    Release,
    Scroll(bool),
}

fn pointer_event(
    window: &gdk::Window,
    ev: Ev,
    button: u32,
    x: f64,
    y: f64,
    state: gdk::ModifierType,
) {
    let pointer = window.display().default_seat().and_then(|s| s.pointer());
    let ty = match ev {
        Ev::Motion => gdk::EventType::MotionNotify,
        Ev::Press => gdk::EventType::ButtonPress,
        Ev::Double => gdk::EventType::DoubleButtonPress,
        Ev::Release => gdk::EventType::ButtonRelease,
        Ev::Scroll(_) => gdk::EventType::Scroll,
    };
    let mut event = gdk::Event::new(ty);
    let device = pointer
        .as_ref()
        .map_or(std::ptr::null_mut(), |p| p.to_glib_none().0);
    // SAFETY: each arm casts to the struct of the type `event` was made with (from `ev`); the window
    // reference given to it is the event's to release; `device` is null or borrowed from `pointer`,
    // which outlives this block.
    unsafe {
        let raw: *mut gdk::ffi::GdkEvent = event.to_glib_none_mut().0;
        match ev {
            Ev::Motion => {
                let m = raw as *mut gdk::ffi::GdkEventMotion;
                (*m).window = window.to_glib_full();
                (*m).send_event = 1;
                (*m).time = gdk::ffi::GDK_CURRENT_TIME as u32;
                (*m).x = x;
                (*m).y = y;
                (*m).state = state.bits();
                (*m).device = device;
            }
            Ev::Scroll(up) => {
                let s = raw as *mut gdk::ffi::GdkEventScroll;
                (*s).window = window.to_glib_full();
                (*s).send_event = 1;
                (*s).time = gdk::ffi::GDK_CURRENT_TIME as u32;
                (*s).x = x;
                (*s).y = y;
                (*s).state = state.bits();
                (*s).direction = if up {
                    gdk::ffi::GDK_SCROLL_UP
                } else {
                    gdk::ffi::GDK_SCROLL_DOWN
                };
                (*s).device = device;
            }
            _ => {
                let b = raw as *mut gdk::ffi::GdkEventButton;
                (*b).window = window.to_glib_full();
                (*b).send_event = 1;
                (*b).time = gdk::ffi::GDK_CURRENT_TIME as u32;
                (*b).x = x;
                (*b).y = y;
                (*b).button = button;
                (*b).state = state.bits();
                (*b).device = device;
            }
        }
        if !device.is_null() {
            gdk::ffi::gdk_event_set_device(raw, device);
        }
        gtk::ffi::gtk_main_do_event(raw);
    }
}

/// A mouse action at (x, y) of the page (CSS px: the view's own window's, at the page's zoom 1).
pub fn mouse(window: &tauri::WebviewWindow, m: &Mouse, _params: &Value) -> Result<Value, String> {
    // GDK's buttons: 1 left, 2 middle, 3 right.
    let (button, mask) = match m.button {
        1 => (2u32, gdk::ModifierType::BUTTON2_MASK),
        2 => (3, gdk::ModifierType::BUTTON3_MASK),
        _ => (1, gdk::ModifierType::BUTTON1_MASK),
    };
    let state = state_of(m.mods);
    let (x, y) = (m.x, m.y);
    let mut events: Vec<(Ev, f64, f64, gdk::ModifierType)> = vec![(Ev::Motion, x, y, state)];
    match m.action.as_str() {
        "move" => {}
        "down" => events.push((Ev::Press, x, y, state)),
        "up" => events.push((Ev::Release, x, y, state | mask)),
        "click" => {
            events.push((Ev::Press, x, y, state));
            events.push((Ev::Release, x, y, state | mask));
        }
        "double" => {
            events.push((Ev::Press, x, y, state));
            events.push((Ev::Release, x, y, state | mask));
            events.push((Ev::Press, x, y, state));
            events.push((Ev::Double, x, y, state));
            events.push((Ev::Release, x, y, state | mask));
        }
        "drag" => {
            let (tx, ty) = m.to.ok_or("a drag needs `to`")?;
            events.push((Ev::Press, x, y, state));
            for i in 1..=8 {
                let f = f64::from(i) / 8.0;
                events.push((Ev::Motion, x + (tx - x) * f, y + (ty - y) * f, state | mask));
            }
            events.push((Ev::Release, tx, ty, state | mask));
        }
        "wheel" => events.push((Ev::Scroll(m.delta_y < 0.0), x, y, state)),
        other => {
            return Err(format!(
                "action {other}: click, double, down, up, move, drag or wheel"
            ))
        }
    }
    for (ev, ex, ey, s) in events {
        on_view(window, move |view| {
            if let Some(w) = view.window() {
                pointer_event(&w, ev, button, ex, ey, s);
            }
        })?;
    }
    Ok(json!({ "target": "gtk_main_do_event", "x": x, "y": y }))
}
