//! The app's `Spawner`: a request opens a window (`index.html?spawn=<token>`) whose first pane
//! takes the request (`create_session` with that token, from that window only), and the pane's
//! session tells the caller its exit.

use crate::spawn::bounds::{self, Rect, Screen, Source};
use crate::spawn::launch::{self, PaneEnv};
use crate::spawn::protocol::Request;
use crate::spawn::server::{ExitNotice, Spawned, Spawner};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::Manager;

/// Termpaper's own variables in a pane: a caller's (of the pane it ran in) are replaced, and an
/// app's own environment never passes them on.
pub const PANE_VARIABLES: &[&str] = &[
    "TERMPAPER_PANE_ID",
    "TERMPAPER_WINDOW",
    "TERMPAPER_PROFILE",
    "TERMPAPER_RUN",
    "TERMPAPER_ZDOTDIR",
];

/// The variables a pane's shell gets: its pane, its window and, in a run with a profile of its
/// own, that profile (so `termpaper -w` from it reaches this app, not the user's).
pub fn pane_variables(pane_id: Option<String>, window: &str) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = pane_id
        .map(|id| vec![("TERMPAPER_PANE_ID".to_string(), id)])
        .unwrap_or_default();
    env.push(("TERMPAPER_WINDOW".into(), window.into()));
    if let Some(profile) = crate::self_test::profile() {
        env.push((
            "TERMPAPER_PROFILE".into(),
            profile.to_string_lossy().into_owned(),
        ));
    }
    env
}

/// A request whose window has not taken it yet.
pub struct Pending {
    pub request: Request,
    pub exit: ExitNotice,
    /// The pane's session, once it has one: where an interrupt goes.
    pub session: Arc<Mutex<Option<String>>>,
    window: String,
}

/// The requests waiting for their windows, by token.
#[derive(Default)]
pub struct Spawns(Mutex<HashMap<String, Pending>>);

impl Spawns {
    fn insert(&self, token: String, pending: Pending) {
        crate::session::lock(&self.0).insert(token, pending);
    }

    /// The request under `token`, for window `label` only (the one opened for it), once.
    pub fn take(&self, token: &str, label: &str) -> Option<Pending> {
        let mut pending = crate::session::lock(&self.0);
        if pending.get(token)?.window != label {
            return None;
        }
        pending.remove(token)
    }

    /// Window `label` has gone: its request, if it never took it, ends unanswered.
    pub fn forget_window(&self, label: &str) {
        crate::session::lock(&self.0).retain(|_, p| p.window != label);
    }
}

/// A `-w`/`-W` pane's process in a new pseudo terminal: `request` run as `launch` says, with the
/// caller's environment (less Termpaper's own variables and the self-test's), and `set` on top.
pub fn pane(
    request: &Request,
    set: Vec<(String, String)>,
) -> Result<(crate::pty::PtySession, Box<dyn std::io::Read + Send>), Box<dyn std::error::Error>> {
    let scripts = scripts();
    let launch = launch::launch(request, &crate::shell::detect_shell(), scripts.as_ref());
    let mut request = request.clone();
    request
        .env
        .retain(|(k, _)| !k.starts_with("TERMPAPER_SELFTEST_"));
    let env = PaneEnv {
        set,
        removed: PANE_VARIABLES.iter().map(|v| v.to_string()).collect(),
    };
    crate::pty::spawn(launch::command(&request, &launch, &env), 24, 80)
}

/// bash's and zsh's startup files for `-w` panes (none on Windows, where none runs them).
#[cfg(unix)]
pub fn scripts() -> Option<launch::Scripts> {
    match crate::spawn::channel::runtime_dir()
        .and_then(|d| launch::install_scripts(&d.join("shell")))
    {
        Ok(s) => Some(s),
        Err(e) => {
            crate::applog::log(&format!("spawn: no startup files for bash and zsh: {e}"));
            None
        }
    }
}

#[cfg(not(unix))]
pub fn scripts() -> Option<launch::Scripts> {
    None
}

/// Listens on this run's channel (the profile's, else the user's), answering with windows.
pub fn listen(app: &tauri::AppHandle) {
    let channel = match crate::spawn::channel::channel(crate::self_test::profile()) {
        Ok(c) => c,
        Err(e) => return crate::applog::log(&format!("spawn: no channel: {e}")),
    };
    match crate::spawn::channel::Listener::bind(&channel) {
        Ok(listener) => {
            crate::applog::log(&format!(
                "spawn: listening on {}",
                channel.address.display()
            ));
            crate::spawn::server::serve(listener, Arc::new(AppSpawner { app: app.clone() }));
        }
        Err(e) => crate::applog::log(&format!(
            "spawn: not listening on {}: {e}",
            channel.address.display()
        )),
    }
}

struct AppSpawner {
    app: tauri::AppHandle,
}

impl Spawner for AppSpawner {
    fn spawn(&self, request: Request, exit: ExitNotice) -> Result<Spawned, String> {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let label = format!("termpaper-spawn-{}", &id[..12]);
        let shell = launch::shell_for(&request, &crate::shell::detect_shell());
        let title = tab_title(&request.command, &shell);
        let place = self.place(&request);
        let session = Arc::new(Mutex::new(None::<String>));
        crate::applog::log(&format!(
            "spawn: window {label}, {} word(s) in {}, {}",
            request.command.len(),
            shell,
            if request.wait {
                "waited for"
            } else {
                "not waited for"
            }
        ));
        let spawns = self.app.state::<Spawns>();
        spawns.insert(
            id.clone(),
            Pending {
                request,
                exit,
                session: session.clone(),
                window: label.clone(),
            },
        );
        let url = format!(
            "index.html?{}",
            query(&[("spawn", &id), ("shell", &shell), ("shellName", &title)])
        );
        let focus = crate::window_takes_focus(&self.app.state::<crate::LaunchArgs>().0);
        if let Err(e) = crate::open_window(&self.app, &label, url, place, focus) {
            spawns.forget_window(&label);
            return Err(format!("no window: {e}"));
        }
        let app = self.app.clone();
        Ok(Spawned {
            window: label,
            interrupt: Box::new(move || {
                if let Some(id) = crate::session::lock(&session).clone() {
                    let _ = app
                        .state::<crate::session::SessionManager>()
                        .write(&id, b"\x03");
                }
            }),
        })
    }
}

impl AppSpawner {
    /// Where the new window goes (logical): from the caller's Termpaper window, else the
    /// frontmost one (never in a self-test run, where that is the user's); None for the default.
    fn place(&self, request: &Request) -> Option<Rect> {
        let screens: Vec<Screen> = self
            .app
            .available_monitors()
            .unwrap_or_default()
            .iter()
            .map(|m| {
                let a = m.work_area();
                Screen {
                    area: Rect {
                        x: a.position.x as f64,
                        y: a.position.y as f64,
                        width: a.size.width as f64,
                        height: a.size.height as f64,
                    },
                    scale: m.scale_factor(),
                }
            })
            .collect();
        let self_test = self.app.state::<crate::LaunchArgs>().0.self_test.is_some();
        let source = request
            .window
            .as_deref()
            .and_then(|label| self.app.get_webview_window(label))
            .filter(|w| !w.is_minimized().unwrap_or(false))
            .and_then(|w| {
                let (p, s) = (w.outer_position().ok()?, w.outer_size().ok()?);
                Some(Source::Physical(Rect {
                    x: p.x as f64,
                    y: p.y as f64,
                    width: s.width as f64,
                    height: s.height as f64,
                }))
            })
            .or_else(|| {
                if self_test {
                    None
                } else {
                    frontmost(&self.app)
                }
            });
        match source {
            Some(source) => Some(bounds::place(source, &screens)),
            None if self_test => {
                let (w, h) = DEFAULT_SIZE;
                crate::self_test::lower_right(&self.app, w, h).map(|(x, y)| Rect {
                    x,
                    y,
                    width: w,
                    height: h,
                })
            }
            None => None,
        }
    }
}

/// A new window's size when there is none to copy (logical), as a new window's from the menu.
pub const DEFAULT_SIZE: (f64, f64) = (900.0, 600.0);

/// The new tab's name: the command, else the shell's name.
pub fn tab_title(command: &[String], shell: &str) -> String {
    let text = if command.is_empty() {
        shell
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or(shell)
            .to_string()
    } else {
        command.join(" ")
    };
    let mut title: String = text.chars().take(40).collect();
    if text.chars().count() > 40 {
        title.push('…');
    }
    title
}

/// `pairs` as a URL's query, each byte but the unreserved ones percent-encoded.
pub fn query(pairs: &[(&str, &str)]) -> String {
    let encode = |s: &str| {
        s.bytes()
            .map(|b| {
                if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                    (b as char).to_string()
                } else {
                    format!("%{b:02X}")
                }
            })
            .collect::<String>()
    };
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", encode(k), encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

/// The frontmost window, where the OS tells: Windows' foreground window (physical pixels, its
/// visible frame), macOS's frontmost on-screen window (points), X11's active window (GDK's pixels).
#[cfg(windows)]
fn frontmost(_app: &tauri::AppHandle) -> Option<Source> {
    #[repr(C)]
    #[derive(Default)]
    struct RectI {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }
    extern "system" {
        fn GetForegroundWindow() -> isize;
        fn IsIconic(hwnd: isize) -> i32;
        fn GetWindowRect(hwnd: isize, rect: *mut RectI) -> i32;
    }
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(hwnd: isize, attr: u32, out: *mut RectI, size: u32) -> i32;
    }
    const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd == 0 || unsafe { IsIconic(hwnd) } != 0 {
        return None;
    }
    let mut r = RectI::default();
    let size = std::mem::size_of::<RectI>() as u32;
    if unsafe { DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &mut r, size) } != 0
        && unsafe { GetWindowRect(hwnd, &mut r) } == 0
    {
        return None;
    }
    Some(Source::Physical(Rect {
        x: r.left as f64,
        y: r.top as f64,
        width: (r.right - r.left) as f64,
        height: (r.bottom - r.top) as f64,
    }))
}

#[cfg(target_os = "macos")]
fn frontmost(_app: &tauri::AppHandle) -> Option<Source> {
    use std::ffi::c_void;
    #[repr(C)]
    #[derive(Default)]
    struct CgRect {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> *const c_void;
        fn CGRectMakeWithDictionaryRepresentation(dict: *const c_void, rect: *mut CgRect) -> bool;
        static kCGWindowLayer: *const c_void;
        static kCGWindowBounds: *const c_void;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFArrayGetCount(array: *const c_void) -> isize;
        fn CFArrayGetValueAtIndex(array: *const c_void, index: isize) -> *const c_void;
        fn CFDictionaryGetValue(dict: *const c_void, key: *const c_void) -> *const c_void;
        fn CFNumberGetValue(number: *const c_void, kind: isize, out: *mut c_void) -> bool;
        fn CFRelease(object: *const c_void);
    }
    const ON_SCREEN_ONLY: u32 = 1;
    const EXCLUDE_DESKTOP: u32 = 16;
    const SINT32: isize = 3;
    unsafe {
        // Front to back: the first window of the normal layer (0) is the frontmost window.
        let list = CGWindowListCopyWindowInfo(ON_SCREEN_ONLY | EXCLUDE_DESKTOP, 0);
        if list.is_null() {
            return None;
        }
        let mut found = None;
        for i in 0..CFArrayGetCount(list) {
            let info = CFArrayGetValueAtIndex(list, i);
            let layer = CFDictionaryGetValue(info, kCGWindowLayer);
            let mut value: i32 = -1;
            if layer.is_null()
                || !CFNumberGetValue(layer, SINT32, (&mut value as *mut i32).cast())
                || value != 0
            {
                continue;
            }
            let bounds = CFDictionaryGetValue(info, kCGWindowBounds);
            let mut r = CgRect::default();
            if !bounds.is_null()
                && CGRectMakeWithDictionaryRepresentation(bounds, &mut r)
                && r.width > 0.0
            {
                found = Some(Source::Logical(Rect {
                    x: r.x,
                    y: r.y,
                    width: r.width,
                    height: r.height,
                }));
                break;
            }
        }
        CFRelease(list);
        found
    }
}

#[cfg(target_os = "linux")]
fn frontmost(app: &tauri::AppHandle) -> Option<Source> {
    use std::ffi::c_void;
    #[repr(C)]
    #[derive(Default)]
    struct GdkRectangle {
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    }
    #[link(name = "gdk-3")]
    extern "C" {
        fn gdk_screen_get_default() -> *mut c_void;
        fn gdk_screen_get_active_window(screen: *mut c_void) -> *mut c_void;
        fn gdk_window_get_frame_extents(window: *mut c_void, rect: *mut GdkRectangle);
    }
    #[link(name = "gobject-2.0")]
    extern "C" {
        fn g_object_unref(object: *mut c_void);
    }
    // GDK on its own thread, the main one. X11's _NET_ACTIVE_WINDOW: none under Wayland.
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let found = unsafe {
            let screen = gdk_screen_get_default();
            let window = if screen.is_null() {
                std::ptr::null_mut()
            } else {
                gdk_screen_get_active_window(screen)
            };
            if window.is_null() {
                None
            } else {
                let mut r = GdkRectangle::default();
                gdk_window_get_frame_extents(window, &mut r);
                g_object_unref(window);
                (r.width > 0).then_some(Rect {
                    x: r.x as f64,
                    y: r.y as f64,
                    width: r.width as f64,
                    height: r.height as f64,
                })
            }
        };
        let _ = tx.send(found);
    })
    .ok()?;
    rx.recv_timeout(std::time::Duration::from_secs(2))
        .ok()
        .flatten()
        .map(Source::Logical)
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn frontmost(_app: &tauri::AppHandle) -> Option<Source> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pending(window: &str) -> Pending {
        Pending {
            request: Request::default(),
            exit: ExitNotice::new(|_| {}),
            session: Arc::default(),
            window: window.into(),
        }
    }

    #[test]
    fn only_the_window_opened_for_a_request_takes_it_and_once() {
        let spawns = Spawns::default();
        spawns.insert("t".into(), pending("w1"));
        assert!(spawns.take("t", "w2").is_none());
        assert!(spawns.take("nope", "w1").is_none());
        assert!(spawns.take("t", "w1").is_some());
        assert!(spawns.take("t", "w1").is_none());
    }

    #[test]
    fn a_window_gone_before_it_took_its_request_ends_it_unanswered() {
        let told = Arc::new(Mutex::new(Vec::new()));
        let spawns = Spawns::default();
        let t = told.clone();
        spawns.insert(
            "t".into(),
            Pending {
                exit: ExitNotice::new(move |code| t.lock().unwrap().push(code)),
                ..pending("w1")
            },
        );
        spawns.forget_window("w2");
        assert!(told.lock().unwrap().is_empty());
        spawns.forget_window("w1");
        assert_eq!(*told.lock().unwrap(), vec![None]);
    }

    #[test]
    fn a_pane_knows_its_window_and_pane() {
        let env = pane_variables(Some("p1".into()), "main");
        assert!(env.contains(&("TERMPAPER_PANE_ID".into(), "p1".into())));
        assert!(env.contains(&("TERMPAPER_WINDOW".into(), "main".into())));
    }

    #[test]
    fn the_tab_is_named_for_the_command_or_the_shell() {
        assert_eq!(tab_title(&["top".into()], "/bin/zsh"), "top");
        assert_eq!(
            tab_title(&["ls".into(), "-la".into()], "/bin/zsh"),
            "ls -la"
        );
        assert_eq!(tab_title(&[], "/bin/zsh"), "zsh");
        assert_eq!(tab_title(&[], r"C:\Windows\System32\cmd.exe"), "cmd.exe");
        let long = tab_title(&["x".repeat(50)], "sh");
        assert_eq!(long.chars().count(), 41);
    }

    #[test]
    fn the_query_is_percent_encoded() {
        assert_eq!(
            query(&[
                ("spawn", "ab12"),
                ("shell", r"C:\a b\cmd.exe"),
                ("shellName", "a&b=ü")
            ]),
            "spawn=ab12&shell=C%3A%5Ca%20b%5Ccmd.exe&shellName=a%26b%3D%C3%BC"
        );
    }
}
