//! The app's `Spawner`: a request opens a window (`index.html?spawn=<token>`) whose first pane
//! takes the request (`create_session` with that token, from that window only), and the pane's
//! session tells the caller its exit.

use crate::spawn::bounds::{self, Rect, Screen, Source};
use crate::spawn::launch::{self, PaneEnv};
use crate::spawn::protocol::Request;
use crate::spawn::server::{ExitNotice, Spawned, Spawner};
use crate::spawn::termenv;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::Manager;

/// The variables a pane's shell gets: Termpaper's terminal (`termenv::own`), its pane, its window
/// and, in a run with a profile of its own, that profile (so `termpaper -w` from it reaches this
/// app, not the user's).
pub fn pane_variables(pane_id: Option<String>, window: &str) -> Vec<(String, String)> {
    let mut env = termenv::own();
    if let Some(id) = pane_id {
        env.push(("TERMPAPER_PANE_ID".to_string(), id));
    }
    env.push(("TERMPAPER_WINDOW".into(), window.into()));
    if let Some(profile) = crate::self_test::profile() {
        env.push((
            "TERMPAPER_PROFILE".into(),
            profile.to_string_lossy().into_owned(),
        ));
    }
    // A self-test's termpaper -w never starts an app of its own (it would take the focus).
    if crate::self_test::self_test_run() {
        env.push((crate::spawn::client::NO_START.into(), "1".into()));
    }
    env
}

/// The terminal's launches (`detach`, by id) that are up, for each that waits (`ToApp::Ready`):
/// the one that started this app, once its first window is open (`up`); each handed over to it,
/// once it took it.
pub struct Gate {
    up: Mutex<Vec<String>>,
    changed: std::sync::Condvar,
}

impl Gate {
    pub const fn new() -> Gate {
        Gate {
            up: Mutex::new(Vec::new()),
            changed: std::sync::Condvar::new(),
        }
    }

    /// Launch `id` is up.
    pub fn mark(&self, id: &str) {
        crate::session::lock(&self.up).push(id.to_string());
        self.changed.notify_all();
    }

    /// Waits up to `wait` for launch `id` to be up: whether it is.
    pub fn wait(&self, id: &str, wait: std::time::Duration) -> bool {
        let up = crate::session::lock(&self.up);
        let (up, _) = self
            .changed
            .wait_timeout_while(up, wait, |up| !up.iter().any(|u| u == id))
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        up.iter().any(|u| u == id)
    }
}

impl Default for Gate {
    fn default() -> Gate {
        Gate::new()
    }
}

/// This app's.
pub static READY: Gate = Gate::new();

/// The app is up, its first window open: the terminal's launch that started it, if one did, may go.
pub fn up() {
    if let Some(id) = crate::spawn::detach::own_mark() {
        READY.mark(id);
    }
}

/// Where a request's pane is: its window has not taken it yet, its process is starting, it runs
/// (in this session), or the caller canceled it before it ran.
#[derive(Debug, Clone, PartialEq)]
pub enum Phase {
    Waiting,
    Starting,
    Running(String),
    Canceled,
}

/// What the caller's Ctrl+C does, by the pane's phase.
#[derive(Debug, PartialEq)]
pub enum OnInterrupt {
    /// Type Ctrl+C into this session.
    Type(String),
    /// Drop the request and close its window: no pane exists yet.
    Cancel,
    /// Nothing more: the starting pane is stopped when its process is up (`Phase::started`).
    Nothing,
}

impl Phase {
    pub fn interrupt(&mut self) -> OnInterrupt {
        match self {
            Phase::Running(id) => OnInterrupt::Type(id.clone()),
            Phase::Waiting => {
                *self = Phase::Canceled;
                OnInterrupt::Cancel
            }
            Phase::Starting => {
                *self = Phase::Canceled;
                OnInterrupt::Nothing
            }
            Phase::Canceled => OnInterrupt::Nothing,
        }
    }

    /// The window takes the request: false if it was canceled first.
    pub fn start(&mut self) -> bool {
        if *self == Phase::Waiting {
            *self = Phase::Starting;
            return true;
        }
        false
    }

    /// The pane's process is up, as `session`: false if it was canceled while it started.
    pub fn started(&mut self, session: String) -> bool {
        if *self == Phase::Starting {
            *self = Phase::Running(session);
            return true;
        }
        false
    }
}

/// The phase a request and its window share.
pub type SharedPhase = Arc<Mutex<Phase>>;

/// A request whose window has not taken it yet.
pub struct Pending {
    pub request: Request,
    pub exit: ExitNotice,
    pub phase: SharedPhase,
    window: String,
    /// A console Windows handed to Termpaper (win_handoff_server.rs): the pane is it, nothing is started.
    #[cfg(windows)]
    pub handed: Option<crate::win_handoff_server::Handed>,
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

    /// The request under `token`, whatever its window (a cancel).
    fn remove(&self, token: &str) -> Option<Pending> {
        crate::session::lock(&self.0).remove(token)
    }

    /// Window `label` has gone: its request, if it never took it, ends unanswered.
    pub fn forget_window(&self, label: &str) {
        crate::session::lock(&self.0).retain(|_, p| p.window != label);
    }
}

/// A `-w`/`-W` pane's process in a new pseudo terminal: `request` run as `launch` says, with the
/// caller's environment (less another terminal's variables, Termpaper's own and the self-test's),
/// and `set` on top.
pub fn pane(
    app: &tauri::AppHandle,
    request: &Request,
    set: Vec<(String, String)>,
) -> Result<(crate::pty::PtySession, Box<dyn std::io::Read + Send>), Box<dyn std::error::Error>> {
    let scripts = scripts(app);
    let launch = launch::launch(request, &crate::shell::detect_shell(), scripts.as_ref());
    let mut request = request.clone();
    request
        .env
        .retain(|(k, _)| !k.starts_with("TERMPAPER_SELFTEST_"));
    let env = PaneEnv {
        set,
        removed: termenv::not_inherited,
    };
    crate::pty::spawn(launch::command(&request, &launch, &env), 24, 80)
}

#[cfg(unix)]
static WRITING_SCRIPTS: Mutex<()> = Mutex::new(());

/// bash's and zsh's startup files for `-w` panes, zsh's for every zsh pane too (its folder report;
/// none on Windows, where none runs them), in the app's own data folder (`shell/`, private), never a
/// temporary one the system cleans: checked at every pane (there, the user's, and as written) and
/// written again if not, one pane at a time.
pub fn scripts(app: &tauri::AppHandle) -> Option<launch::Scripts> {
    #[cfg(windows)]
    {
        let _ = app;
        None
    }
    #[cfg(unix)]
    {
        let _one_at_a_time = crate::session::lock(&WRITING_SCRIPTS);
        let dir = crate::config::data_dir(app).map_err(|e| std::io::Error::other(e.to_string()));
        match dir.and_then(|d| {
            std::fs::create_dir_all(&d)?;
            launch::install_scripts(&d.join("shell"))
        }) {
            Ok(s) => Some(s),
            Err(e) => {
                crate::applog::warn(&format!("spawn: no startup files for bash and zsh: {e}"));
                None
            }
        }
    }
}

/// Listens on this run's channel (the profile's, else the user's), answering with windows; and
/// with `claimed`, the listener the launch took the launch channel with (`instance::claim`): on
/// Linux and macOS that is the user's channel itself, on Windows a pipe of the logon session's,
/// beside the user's (`channel::launch_channel`).
pub fn listen(app: &tauri::AppHandle, claimed: Option<crate::spawn::channel::Listener>) {
    use crate::spawn::channel;
    let channel = match channel::channel(crate::self_test::profile()) {
        Ok(c) => c,
        Err(e) => return crate::applog::error(&format!("spawn: no channel: {e}")),
    };
    let spawner: Arc<AppSpawner> = Arc::new(AppSpawner { app: app.clone() });
    let mut claimed = claimed;
    if let Some(launches) = channel::launch_channel()
        .ok()
        .filter(|c| c.address != channel.address)
    {
        if let Some(listener) = claimed.take() {
            crate::applog::info(&format!(
                "spawn: listening for launches on {}",
                launches.address.display()
            ));
            crate::spawn::server::serve(listener, spawner.clone());
        }
    }
    match claimed.map_or_else(|| channel::Listener::bind(&channel), Ok) {
        Ok(listener) => {
            crate::applog::info(&format!(
                "spawn: listening on {}",
                channel.address.display()
            ));
            // Written before the first request, off the UI thread.
            let handle = app.clone();
            std::thread::spawn(move || {
                scripts(&handle);
            });
            crate::spawn::server::serve(listener, spawner);
        }
        Err(e) => crate::applog::error(&format!(
            "spawn: not listening on {}: {e}",
            channel.address.display()
        )),
    }
}

/// A window running `command` in folder `cwd`, as a `termpaper -W` request from the app itself would
/// open one (the app's environment, its default shell): for a script or URL the system opens with
/// Termpaper (`open_with`). Nobody hears the exit.
pub fn open_command(
    app: &tauri::AppHandle,
    command: Vec<String>,
    cwd: String,
) -> Result<(), String> {
    let request = Request {
        cwd,
        env: std::env::vars().collect(),
        shell: None,
        command,
        window: None,
        wait: false,
        note: None,
        title: None,
        hold: false,
    };
    let spawner = AppSpawner { app: app.clone() };
    spawner.spawn(request, ExitNotice::new(|_| {})).map(|_| ())
}

/// A window for a console Windows handed to Termpaper as the default terminal (win_handoff_server.rs):
/// its pane is that console, titled as the program is, in a new window placed as `-W`'s.
#[cfg(windows)]
pub fn open_handed(
    app: &tauri::AppHandle,
    handed: crate::win_handoff_server::Handed,
) -> Result<(), String> {
    let id = uuid::Uuid::new_v4().simple().to_string();
    let label = format!("termpaper-spawn-{}", &id[..12]);
    let title = handed.title.clone();
    let request = Request {
        cwd: String::new(),
        env: Vec::new(),
        shell: None,
        command: vec![title.clone()],
        window: None,
        wait: false,
        note: None,
        title: None,
        hold: false,
    };
    let spawner = AppSpawner { app: app.clone() };
    let place = spawner.place(&request);
    let spawns = app.state::<Spawns>();
    spawns.insert(
        id.clone(),
        Pending {
            request,
            exit: ExitNotice::new(|_| {}),
            phase: Arc::new(Mutex::new(Phase::Waiting)),
            window: label.clone(),
            handed: Some(handed),
        },
    );
    let url = format!(
        "index.html?{}",
        query(&[("spawn", &id), ("shell", &title), ("shellName", &title)])
    );
    // Focused, as the user just started the program; never in a dev harness or self-test run.
    let focus = crate::window_takes_focus(&app.state::<crate::LaunchArgs>().0);
    if let Err(e) = crate::open_window(app, &label, url, place, focus) {
        spawns.forget_window(&label);
        return Err(format!("no window: {e}"));
    }
    Ok(())
}

/// The caller's Ctrl+C (`OnInterrupt` by its phase), or its going away before the pane ran.
fn on_interrupt(app: &tauri::AppHandle, token: &str, label: &str, phase: &SharedPhase, gone: bool) {
    let action = {
        let mut phase = crate::session::lock(phase);
        if gone && matches!(*phase, Phase::Running(_)) {
            return;
        }
        phase.interrupt()
    };
    match action {
        OnInterrupt::Type(id) if !gone => {
            let _ = app
                .state::<crate::session::SessionManager>()
                .write(&id, b"\x03");
        }
        OnInterrupt::Cancel => {
            if let Some(pending) = app.state::<Spawns>().remove(token) {
                // As a command stopped by Ctrl+C.
                pending.exit.send(Some(130));
            }
            crate::applog::info(&format!(
                "spawn: window {label} canceled before its pane ran"
            ));
            if let Some(w) = app.get_webview_window(label) {
                let _ = crate::teardown::destroy(&w);
            }
        }
        _ => {}
    }
}

/// The window of a request canceled while its pane started: closed.
pub fn close_canceled(app: &tauri::AppHandle, label: &str) {
    crate::applog::info(&format!(
        "spawn: window {label} canceled while its pane started"
    ));
    if let Some(w) = app.get_webview_window(label) {
        let _ = crate::teardown::destroy(&w);
    }
}

struct AppSpawner {
    app: tauri::AppHandle,
}

impl Spawner for AppSpawner {
    fn ready(&self, id: &str) -> Result<(), String> {
        if READY.wait(id, crate::spawn::client::START_WAIT) {
            Ok(())
        } else {
            Err("its window did not open within 30 s".into())
        }
    }

    fn accepted(&self, id: &str) {
        READY.mark(id);
    }

    fn launch(&self, args: Vec<String>, cwd: String) {
        crate::applog::info(&format!(
            "a launch handed over: {} argument(s)",
            args.len().saturating_sub(1)
        ));
        crate::handle_new_instance(&self.app, args, cwd);
    }

    fn spawn(&self, request: Request, exit: ExitNotice) -> Result<Spawned, String> {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let label = format!("termpaper-spawn-{}", &id[..12]);
        let shell = launch::shell_for(&request, &crate::shell::detect_shell());
        // A launcher's title, else the command's.
        let title = request
            .title
            .clone()
            .unwrap_or_else(|| tab_title(&request.command, &shell));
        let place = self.place(&request);
        let phase: SharedPhase = Arc::new(Mutex::new(Phase::Waiting));
        crate::applog::info(&format!(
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
                phase: phase.clone(),
                window: label.clone(),
                #[cfg(windows)]
                handed: None,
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
        let (app, token, window, p) = (self.app.clone(), id.clone(), label.clone(), phase.clone());
        let (app2, token2, window2) = (self.app.clone(), id, label.clone());
        Ok(Spawned {
            window: label,
            interrupt: Box::new(move || on_interrupt(&app, &token, &window, &p, false)),
            gone: Box::new(move || on_interrupt(&app2, &token2, &window2, &phase, true)),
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
                // Its size as a window is opened at it, its inner size (window-options.ts
                // `windowSize`): the outer one has what the system adds round it.
                let (p, s) = (w.outer_position().ok()?, w.inner_size().ok()?);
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
    use crate::platform::win::IsIconic;
    extern "system" {
        fn GetForegroundWindow() -> isize;
        fn GetWindowRect(hwnd: isize, rect: *mut RectI) -> i32;
    }
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(hwnd: isize, attr: u32, out: *mut RectI, size: u32) -> i32;
    }
    const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
    // SAFETY: GetForegroundWindow takes nothing; IsIconic takes any window handle (a stale one fails).
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd == 0 || unsafe { IsIconic(hwnd) } != 0 {
        return None;
    }
    let mut r = RectI::default();
    let size = std::mem::size_of::<RectI>() as u32;
    // SAFETY: `r` is a live RECT of the size passed; when DWM fails, GetWindowRect is the fallback.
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
        // A CGRect's four doubles (screen_space.rs declares it so too: one signature).
        fn CGRectMakeWithDictionaryRepresentation(dict: *const c_void, rect: *mut [f64; 4])
            -> bool;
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
    // SAFETY: `list` is checked for null and released once; the values read from it are borrowed (CF's Get rule) and used only while it lives; the out-pointers are live locals of the types asked for.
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
                && CGRectMakeWithDictionaryRepresentation(bounds, (&mut r as *mut CgRect).cast())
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
        // SAFETY: on the main thread, as GDK requires; the active window is a new reference, unreffed once; `r` is a live GdkRectangle.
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
    use crate::spawn::protocol::ToCaller;

    fn pending(window: &str) -> Pending {
        Pending {
            request: Request::default(),
            exit: ExitNotice::new(|_| {}),
            phase: Arc::new(Mutex::new(Phase::Waiting)),
            window: window.into(),
            #[cfg(windows)]
            handed: None,
        }
    }

    #[test]
    fn each_launch_waits_for_its_own_to_be_up() {
        let gate = Arc::new(Gate::new());
        assert!(!gate.wait("a", std::time::Duration::from_millis(50)));
        let g = gate.clone();
        let waiter = std::thread::spawn(move || g.wait("a", std::time::Duration::from_secs(5)));
        std::thread::sleep(std::time::Duration::from_millis(50));
        gate.mark("b");
        assert!(
            !gate.wait("a", std::time::Duration::from_millis(50)),
            "another's"
        );
        gate.mark("a");
        assert!(waiter.join().unwrap());
        assert!(gate.wait("a", std::time::Duration::ZERO), "and stays up");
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
                exit: ExitNotice::new(move |m| t.lock().unwrap().push(m)),
                ..pending("w1")
            },
        );
        spawns.forget_window("w2");
        assert!(told.lock().unwrap().is_empty());
        spawns.forget_window("w1");
        assert_eq!(*told.lock().unwrap(), vec![ToCaller::Exit { code: None }]);
    }

    #[test]
    fn ctrl_c_before_the_pane_runs_cancels_and_after_types_it() {
        let mut p = Phase::Waiting;
        assert_eq!(p.interrupt(), OnInterrupt::Cancel);
        assert!(!p.start(), "a canceled request is not started");
        assert_eq!(p.interrupt(), OnInterrupt::Nothing);

        let mut p = Phase::Waiting;
        assert!(p.start());
        assert_eq!(p.interrupt(), OnInterrupt::Nothing);
        assert!(
            !p.started("s".into()),
            "canceled while it started: stopped once up"
        );

        let mut p = Phase::Waiting;
        assert!(p.start());
        assert!(p.started("s".into()));
        assert_eq!(p.interrupt(), OnInterrupt::Type("s".into()));
        assert_eq!(
            p.interrupt(),
            OnInterrupt::Type("s".into()),
            "every Ctrl+C reaches it"
        );
    }

    #[test]
    fn a_pane_says_it_is_termpaper_and_knows_its_window() {
        let env = pane_variables(None, "w");
        assert!(env.contains(&("TERM_PROGRAM".into(), "Termpaper".into())));
        assert!(env.contains(&("TERMPAPER_WINDOW".into(), "w".into())));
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
