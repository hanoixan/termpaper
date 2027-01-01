//! Linux, KDE Plasma on Wayland: a restored window back where it was saved. Wayland lets no app
//! place its own windows (tao's `set_position` does nothing there), so Termpaper asks KWin to: it
//! loads a small KWin script over the session bus (org.kde.KWin /Scripting `loadScript`, then the
//! script's `run`), which moves the one window that is Termpaper's own (KWin's `pid` for it is this
//! process) and has this window's token in its title for the moment it takes, to the saved place
//! and size. Nothing is done without Wayland, without KDE, or without a session bus (the no-bus rule:
//! `sessionbus`); a call that fails is logged and given up. On X11 tao places the window itself.
//!
//! Wayland tells no app where its window is either (GTK reads 0, 0), so a window's place is read back
//! from KWin the same way (`window_kwin_geometry`): a script that finds the window by its token reports
//! its frame's place and its client's size to Termpaper over the bus (`callDBus` to a small object
//! Termpaper serves on its own connection, `GEOMETRY_PATH`). A place never read is never sent to KWin.
//!
//! The token reaches KWin only once GTK has sent the new title, on its own thread, a moment after
//! `set_title` returns: a script run before then finds no window and does nothing (the Linux test machine's hand check
//! 5: a restored window left where KWin first put it, the other window's place). So the moving script
//! reports too, and each script is run again until KWin reports the window (`linux::ask`).
//!
//! KWin applies a move to a Wayland window once the window has taken the new size, after the script
//! returns: what the script reports is where the window was. So the window is read back a moment later
//! (`SETTLE`), and moved again while it is not where asked (`window_place`), each read logged. Each run
//! of a script reports under a tag of its own (`report_tag`), so a late report of an earlier run is never
//! taken as a later one's (a move's, where the window was, as the read after it).
//!
//! A window that is not to take the focus (the dev harness's unfocused run) opens behind the user's
//! active window, and KWin sends a covered window no frame callbacks: its page draws nothing, it never
//! takes a new size (so KWin never moves it), and its transitions stand still. In such a run each
//! window is kept above the others (`keep_above`), never activated.

/// The address `sessionbus` makes up to fail (its NO_BUS_ADDRESS; a module of Linux's alone).
#[cfg(any(target_os = "linux", test))]
const NO_BUS: &str = "unix:path=/dev/null/termpaper-no-session-bus";

/// Whether KWin can be asked to place a window here: a Wayland session (`wayland_display`, and GDK
/// not told to use X11, `gdk_backend`), KDE's (`desktop`, `XDG_CURRENT_DESKTOP`), and a session bus
/// that is not the one `sessionbus` made up to fail (`bus`).
#[cfg(any(target_os = "linux", test))]
pub fn wanted(
    wayland_display: Option<&str>,
    gdk_backend: Option<&str>,
    desktop: Option<&str>,
    bus: Option<&str>,
) -> bool {
    wayland_display.is_some_and(|d| !d.is_empty())
        && gdk_backend.is_none_or(|b| b.split(',').next() != Some("x11"))
        && desktop.is_some_and(|d| d.split(':').any(|p| p.eq_ignore_ascii_case("KDE")))
        && bus.is_some_and(|b| !b.is_empty() && b != NO_BUS)
}

/// The place a window is moved to: logical pixels, its outer position and its inner size (as the
/// session files save them).
#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// `token` as a script's string: letters and digits, nothing else.
#[cfg(any(target_os = "linux", test))]
fn clean_token(token: &str) -> String {
    token.replace(|c: char| !c.is_ascii_alphanumeric(), "")
}

/// What run `run` of a script for `token` reports under: the token and the run, so a report is taken
/// only by the run that asked for it.
#[cfg(any(target_os = "linux", test))]
pub fn report_tag(token: &str, run: u64) -> String {
    format!("{}r{run}", clean_token(token))
}

/// The KWin script that moves the window of process `pid` whose title has `token` to `place`: its
/// frame at the saved position, its client area the saved size (the frame's decoration added); then
/// reports where it put it, as `read_script` does, to `service`, under run `run`'s tag.
/// KWin 6's `workspace.windowList()`, else KWin 5's `clientList()`.
#[cfg(any(target_os = "linux", test))]
pub fn script(token: &str, run: u64, pid: u32, place: Place, service: &str) -> String {
    let tag = report_tag(token, run);
    let token = clean_token(token);
    let service = clean_service(service);
    format!(
        r#"(function () {{
  const all = workspace.windowList ? workspace.windowList() : workspace.clientList();
  for (const w of all) {{
    if (w.pid !== {pid} || String(w.caption).indexOf("{token}") < 0) continue;
    const frame = w.frameGeometry;
    const client = w.clientGeometry || frame;
    const dw = frame.width - client.width;
    const dh = frame.height - client.height;
    w.frameGeometry = {{ x: {x}, y: {y}, width: {width} + dw, height: {height} + dh }};
    const now = w.frameGeometry;
    const inside = w.clientGeometry || now;
    callDBus("{service}", "{GEOMETRY_PATH}", "{GEOMETRY_INTERFACE}", "Report", "{tag}",
      String(now.x), String(now.y), String(inside.width), String(inside.height));
  }}
}})();
"#,
        x = place.x.round(),
        y = place.y.round(),
        width = place.width.round(),
        height = place.height.round(),
    )
}

/// The KWin script that reports where the pointer is (`workspace.cursorPos`, in the same logical px as
/// a window's frame) to `service`'s `Report`, under run `run`'s tag for `token`: a torn-off tab's new
/// window is put under it (Wayland tells no app where the pointer is on the screen). Width and height 0.
#[cfg(any(target_os = "linux", test))]
pub fn cursor_script(token: &str, run: u64, service: &str) -> String {
    let tag = report_tag(token, run);
    let service = clean_service(service);
    format!(
        r#"(function () {{
  const at = workspace.cursorPos;
  callDBus("{service}", "{GEOMETRY_PATH}", "{GEOMETRY_INTERFACE}", "Report", "{tag}",
    String(at.x), String(at.y), "0", "0");
}})();
"#
    )
}

/// The object KWin's read script reports a window's place to, on Termpaper's own bus connection.
#[cfg(any(target_os = "linux", test))]
const GEOMETRY_PATH: &str = "/org/termpaper/Geometry";
#[cfg(any(target_os = "linux", test))]
const GEOMETRY_INTERFACE: &str = "org.termpaper.Geometry";

/// The KWin script that reports where the window of process `pid` whose title has `token` is: its
/// frame's place and its client area's size (as `script` takes them), each as text, to `service`'s
/// `Report` (`GEOMETRY_PATH`), with run `run`'s tag first. With `keep_above`, it keeps the window above
/// the others first (`keep_above`: never activated).
#[cfg(any(target_os = "linux", test))]
pub fn read_script(token: &str, run: u64, pid: u32, service: &str, keep_above: bool) -> String {
    let tag = report_tag(token, run);
    let token = clean_token(token);
    let service = clean_service(service);
    let above = if keep_above {
        "w.keepAbove = true;\n    "
    } else {
        ""
    };
    format!(
        r#"(function () {{
  const all = workspace.windowList ? workspace.windowList() : workspace.clientList();
  for (const w of all) {{
    if (w.pid !== {pid} || String(w.caption).indexOf("{token}") < 0) continue;
    {above}const frame = w.frameGeometry;
    const client = w.clientGeometry || frame;
    callDBus("{service}", "{GEOMETRY_PATH}", "{GEOMETRY_INTERFACE}", "Report", "{tag}",
      String(frame.x), String(frame.y), String(client.width), String(client.height));
  }}
}})();
"#
    )
}

/// The KWin script that watches the window of process `pid` whose title has `token` (screen space
/// backgrounds, screen_space.rs): reports its client area's place and size to `service`'s `Report`
/// under `tag` now, and again at each change of its frame (a drag, a resize, a move KWin makes), for as
/// long as the script is loaded (`watch`). KWin 6's `frameGeometryChanged`, else KWin 5's
/// `geometryChanged`. When its window goes (closed, or Termpaper ended however it ended: KWin 6's
/// `windowRemoved`, KWin 5's `clientRemoved`) it unloads itself, by its name in KWin, `plugin`.
#[cfg(any(target_os = "linux", test))]
pub fn watch_script(token: &str, tag: &str, pid: u32, service: &str, plugin: &str) -> String {
    let tag = clean_token(tag);
    let token = clean_token(token);
    let service = clean_service(service);
    let plugin = clean_service(plugin);
    format!(
        r#"(function () {{
  const all = workspace.windowList ? workspace.windowList() : workspace.clientList();
  for (const w of all) {{
    if (w.pid !== {pid} || String(w.caption).indexOf("{token}") < 0) continue;
    const report = function () {{
      const c = w.clientGeometry || w.frameGeometry;
      callDBus("{service}", "{GEOMETRY_PATH}", "{GEOMETRY_INTERFACE}", "Report", "{tag}",
        String(c.x), String(c.y), String(c.width), String(c.height));
    }};
    const changed = w.frameGeometryChanged || w.geometryChanged;
    if (changed) changed.connect(report);
    const removed = workspace.windowRemoved || workspace.clientRemoved;
    if (removed) removed.connect(function (gone) {{
      if (gone === w) callDBus("org.kde.KWin", "/Scripting", "org.kde.kwin.Scripting", "unloadScript", "{plugin}");
    }});
    report();
    return;
  }}
}})();
"#
    )
}

/// The start of every watch script's name in KWin (`watch_plugin`).
#[cfg(any(target_os = "linux", test))]
const WATCH_PREFIX: &str = "termpaper-watch-";

/// Window `label`'s watch script's name in KWin: Termpaper's prefix, the process and the window. One a
/// window: loading it again replaces it (`linux::start_watch` unloads the name first), and a later start
/// knows the process it was for (`plugin_pid`).
#[cfg(any(target_os = "linux", test))]
pub fn watch_plugin(pid: u32, label: &str) -> String {
    format!("{WATCH_PREFIX}{pid}-{}", clean_token(label))
}

/// The process a watch script was loaded for, from its name (`watch_plugin`); None for another name.
#[cfg(any(target_os = "linux", test))]
fn plugin_pid(name: &str) -> Option<u32> {
    let rest = name.strip_prefix(WATCH_PREFIX)?;
    let (pid, label) = rest.split_once('-')?;
    (!label.is_empty()).then_some(())?;
    pid.parse().ok()
}

/// Of the watch scripts the list names (`names`, the list's lines), those to unload at a start (their
/// process is not a running Termpaper: `alive` says, and this process's own are an earlier process's
/// with the same pid unless `own` holds them) and those to keep. Lines that are no watch's name are
/// dropped.
#[cfg(any(target_os = "linux", test))]
pub fn stale_watches(
    names: &str,
    me: u32,
    own: &[String],
    alive: impl Fn(u32) -> bool,
) -> (Vec<String>, Vec<String>) {
    let mut stale = Vec::new();
    let mut kept = Vec::new();
    for name in names.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let Some(pid) = plugin_pid(name) else {
            continue;
        };
        let live = if pid == me {
            own.iter().any(|o| o == name)
        } else {
            alive(pid)
        };
        let into = if live { &mut kept } else { &mut stale };
        if !into.iter().any(|n| n == name) {
            into.push(name.to_string());
        }
    }
    (stale, kept)
}

/// Each window's watch's turn number: every on and off counts it up, and a start or a stop acts only
/// while it is still the window's latest (`Generations::current`), so a quick on, off, on keeps one
/// script and never one the user turned off.
#[cfg(any(target_os = "linux", test))]
#[derive(Default)]
pub struct Generations(Vec<(String, u64)>);

#[cfg(any(target_os = "linux", test))]
impl Generations {
    /// A new turn for window `label`: its number.
    pub fn bump(&mut self, label: &str) -> u64 {
        match self.0.iter_mut().find(|(l, _)| l == label) {
            Some((_, n)) => {
                *n += 1;
                *n
            }
            None => {
                self.0.push((label.to_string(), 1));
                1
            }
        }
    }

    /// Whether turn `n` is still window `label`'s latest.
    pub fn current(&self, label: &str, n: u64) -> bool {
        self.0.iter().any(|(l, m)| l == label && *m == n)
    }

    /// Window `label` is gone.
    pub fn forget(&mut self, label: &str) {
        self.0.retain(|(l, _)| l != label);
    }
}

/// A bus name as a script's string: what a unique name has, nothing else.
#[cfg(any(target_os = "linux", test))]
fn clean_service(service: &str) -> String {
    service.replace(
        |c: char| !(c.is_ascii_alphanumeric() || c == ':' || c == '.' || c == '_' || c == '-'),
        "",
    )
}

/// Each window's turn for a job with a token in its title (`with_token`), by label.
#[cfg(target_os = "linux")]
type Turns = std::collections::HashMap<String, std::sync::Arc<tauri::async_runtime::Mutex<()>>>;
#[cfg(target_os = "linux")]
static TURNS: std::sync::Mutex<Option<Turns>> = std::sync::Mutex::new(None);

/// `window`'s turn for a job with KWin (`with_token`, a watch's off).
#[cfg(target_os = "linux")]
fn turn_of(window: &tauri::WebviewWindow) -> std::sync::Arc<tauri::async_runtime::Mutex<()>> {
    crate::session::lock(&TURNS)
        .get_or_insert_with(Turns::new)
        .entry(window.label().to_string())
        .or_default()
        .clone()
}

/// Runs `job` with `token` in `window`'s title, by which a script finds it, and gives the title back.
/// One job at a time for a window: two at once (a set's Update reading the window while a restore still
/// places it) would each put back the title they read, the other's token in it, for good (the final
/// review's M3). The title given back is the window's then without the token, so a title the page set
/// meanwhile is kept.
#[cfg(target_os = "linux")]
async fn with_token<T: Send + 'static>(
    window: &tauri::WebviewWindow,
    job: impl FnOnce(String) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let turn = turn_of(window);
    let _turn = turn.lock().await;
    let token = uuid::Uuid::new_v4().simple().to_string();
    let title = window.title().unwrap_or_else(|_| "Termpaper".into());
    let tail = format!(" {token}");
    let _ = window.set_title(&format!("{title}{tail}"));
    let done = tauri::async_runtime::spawn_blocking(move || job(token))
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);
    let now = window.title().unwrap_or(title);
    let _ = window.set_title(now.replace(&tail, "").as_str());
    done
}

/// Window `label` is gone: its turn goes with it (one a window, kept for every window ever opened).
pub fn forget(label: &str) {
    #[cfg(target_os = "linux")]
    if let Some(turns) = crate::session::lock(&TURNS).as_mut() {
        turns.remove(label);
    }
    #[cfg(target_os = "linux")]
    linux::end_watch(label);
    #[cfg(not(target_os = "linux"))]
    let _ = label;
}

/// Whether KWin can place and read this process's windows (`wanted`, from the environment).
#[cfg(target_os = "linux")]
pub fn here() -> bool {
    let var = |k: &str| std::env::var(k).ok();
    wanted(
        var("WAYLAND_DISPLAY").as_deref(),
        var("GDK_BACKEND").as_deref(),
        var("XDG_CURRENT_DESKTOP").as_deref(),
        var("DBUS_SESSION_BUS_ADDRESS").as_deref(),
    )
}

/// Where KWin has `window`: its frame's place and its client area's size, logical px. None where KWin
/// is not asked (`here`), or it did not answer (logged).
#[cfg(target_os = "linux")]
pub async fn geometry(window: &tauri::WebviewWindow) -> Option<Place> {
    if !here() {
        return None;
    }
    let label = window.label().to_string();
    let read = with_token(window, |token| {
        let file = std::env::temp_dir().join(format!("termpaper-kwin-read-{token}.js"));
        let plugin = format!("termpaper-read-{token}");
        let pid = std::process::id();
        let place = linux::ask(&file, &plugin, &token, |service, run| {
            read_script(&token, run, pid, service, false)
        });
        let _ = std::fs::remove_file(&file);
        place.map(|(place, _)| place)
    })
    .await;
    match read {
        Ok(place) => Some(place),
        Err(e) => {
            crate::applog::warn(&format!("kwin: window {label}'s place not read ({e})"));
            None
        }
    }
}

/// Where KWin has this window (`geometry`); null where it cannot be read.
#[tauri::command]
pub async fn window_kwin_geometry(window: tauri::WebviewWindow) -> Option<serde_json::Value> {
    #[cfg(target_os = "linux")]
    {
        geometry(&window).await.map(|p| serde_json::json!(p))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window;
        None
    }
}

/// Whether KWin can tell this process's windows' places as they change (`watch`): where it can be asked
/// at all (`here`).
pub fn watch_here() -> bool {
    #[cfg(target_os = "linux")]
    return here();
    #[cfg(not(target_os = "linux"))]
    false
}

/// Where KWin last reported window `label`'s client area (`watch`), logical px; None before its first
/// report, or with no watch.
#[cfg(target_os = "linux")]
pub fn watched_place(label: &str) -> Option<Place> {
    linux::watched(label)
}

/// Screen space backgrounds on KDE's Wayland (screen_space.rs): KWin is asked to report `window`'s place
/// at each change (`watch_script`, by its name `watch_plugin`, loaded until the watch ends: `on` false,
/// the window gone, Termpaper's end, or failing those its window's going, which unloads it), each report
/// told to the window (`screen_space::tell`); or, `on` false, the watch ends. Each on and off is a turn
/// (`Generations`): a start or a stop that is no longer the latest does nothing, and leaves nothing
/// loaded. Its title holds a token for the moment the script takes to find it. Logged either way; a
/// start that failed is told to the window (`screen_space::failed`). In the background.
#[cfg(target_os = "linux")]
pub fn watch(window: tauri::WebviewWindow, on: bool) {
    let label = window.label().to_string();
    if on && (!here() || linux::watching(&label)) {
        return;
    }
    let turn = linux::bump(&label);
    let pid = std::process::id();
    let plugin = watch_plugin(pid, &label);
    if !on {
        linux::stop_watch(&label);
        // Unloaded in the window's turn (after any start before it), unless an on came since: its
        // start replaces the script.
        tauri::async_runtime::spawn(async move {
            let kwin = turn_of(&window);
            let _kwin = kwin.lock().await;
            if linux::current(&label, turn) {
                let _ = tauri::async_runtime::spawn_blocking(move || linux::unload_watch(&plugin))
                    .await;
            }
        });
        return;
    }
    tauri::async_runtime::spawn(async move {
        let watched = window.clone();
        let started = with_token(&window, move |token| {
            let file = std::env::temp_dir().join(format!("termpaper-kwin-watch-{token}.js"));
            let tries =
                linux::start_watch(&file, &plugin, &token, watched, turn, |service, tag| {
                    watch_script(&token, tag, pid, service, &plugin)
                });
            let _ = std::fs::remove_file(&file);
            tries
        })
        .await;
        match started {
            Ok(tries) => crate::applog::info(&format!(
                "kwin: window {label}'s place watched (screen space background; {tries} run(s))"
            )),
            Err(e) => {
                crate::applog::warn(&format!(
                    "kwin: window {label}'s place not watched ({e}): its background stays in the window"
                ));
                if linux::current(&label, turn) {
                    crate::screen_space::failed(&window, &format!("KWin did not report this window's place ({e}), so the background stays in the window."));
                }
            }
        }
    });
}

/// Every watch script this process loaded, unloaded now, before it ends (its `RunEvent::Exit`), and
/// taken off the list (`linux::list`). Nothing without KWin.
/// The windows that were watched, for `watch_again`.
pub fn unload_all_watches() -> Vec<String> {
    #[cfg(target_os = "linux")]
    if here() {
        return linux::unload_all();
    }
    Vec::new()
}

/// Termpaper goes on after `unload_all_watches` (a restart in place whose exec failed): the windows
/// `labels` that are still open are watched again. Nothing without KWin.
#[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
#[cfg_attr(not(unix), allow(dead_code))]
pub fn watch_again(app: &tauri::AppHandle, labels: Vec<String>) {
    #[cfg(target_os = "linux")]
    {
        use tauri::Manager;
        for label in labels {
            if let Some(window) = app.get_webview_window(&label) {
                watch(window, true);
            }
        }
    }
}

/// At a start: the watch scripts an earlier Termpaper left loaded in KWin (it crashed, or was ended
/// before it could unload them; the list names them, `linux::list`), unloaded, those of a Termpaper
/// still running kept. Logged. In the background: a few bus calls; no watch is loaded until it is done
/// (`linux::start_watch` waits for it).
pub fn clean_stale_watches() {
    #[cfg(target_os = "linux")]
    if here() {
        std::thread::spawn(linux::clean_stale);
    }
}

/// Where KWin has `window`'s client area (the page's top left, logical px), read by a script of its own,
/// apart from any watch: a dragged tab's or pane's place on the screen (`window_kwin_client`), and the dev
/// harness's outside reading of the window's place. None where KWin is not asked, or did not answer.
#[cfg(target_os = "linux")]
pub async fn client_place(window: &tauri::WebviewWindow) -> Option<Place> {
    if !here() {
        return None;
    }
    with_token(window, |token| {
        let file = std::env::temp_dir().join(format!("termpaper-kwin-client-{token}.js"));
        let plugin = format!("termpaper-client-{token}");
        let pid = std::process::id();
        let place = linux::ask(&file, &plugin, &token, |service, run| {
            client_script(&token, run, pid, service)
        });
        let _ = std::fs::remove_file(&file);
        place.map(|(place, _)| place)
    })
    .await
    .ok()
}

/// The KWin script that reports where the window of process `pid` whose title has `token` has its
/// client area: its place and size, under run `run`'s tag (`client_place`).
#[cfg(any(target_os = "linux", test))]
pub fn client_script(token: &str, run: u64, pid: u32, service: &str) -> String {
    let tag = report_tag(token, run);
    let token = clean_token(token);
    let service = clean_service(service);
    format!(
        r#"(function () {{
  const all = workspace.windowList ? workspace.windowList() : workspace.clientList();
  for (const w of all) {{
    if (w.pid !== {pid} || String(w.caption).indexOf("{token}") < 0) continue;
    const c = w.clientGeometry || w.frameGeometry;
    callDBus("{service}", "{GEOMETRY_PATH}", "{GEOMETRY_INTERFACE}", "Report", "{tag}",
      String(c.x), String(c.y), String(c.width), String(c.height));
  }}
}})();
"#
    )
}

/// Keeps `window` above the others, never activated, where KWin can be asked (`here`) and the run's
/// windows take no focus (the dev harness's unfocused run): opened behind the active window, covered, it
/// would draw nothing (the module's doc). Logged either way. In the background: as its page starts.
#[cfg(target_os = "linux")]
pub fn keep_above_unfocused(window: tauri::WebviewWindow) {
    if !crate::dev_harness::unfocused() || !here() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let label = window.label().to_string();
        let kept = with_token(&window, |token| {
            let file = std::env::temp_dir().join(format!("termpaper-kwin-above-{token}.js"));
            let plugin = format!("termpaper-above-{token}");
            let pid = std::process::id();
            let place = linux::ask(&file, &plugin, &token, |service, run| {
                read_script(&token, run, pid, service, true)
            });
            let _ = std::fs::remove_file(&file);
            place
        })
        .await;
        let level = if kept.is_ok() {
            crate::applog::Level::Info
        } else {
            crate::applog::Level::Warn
        };
        crate::applog::log(
            level,
            &match kept {
                Ok(_) => format!("kwin: window {label} kept above the others (an unfocused run)"),
                Err(e) => format!("kwin: window {label} not kept above the others ({e})"),
            },
        );
    });
}

#[cfg(target_os = "linux")]
mod linux {
    use gtk::glib::prelude::*;
    use gtk::glib::Variant;

    const WAIT_MS: i32 = 3000;

    fn call(
        bus: &gtk::gio::DBusConnection,
        path: &str,
        interface: &str,
        method: &str,
        args: Option<&Variant>,
    ) -> Result<Variant, String> {
        bus.call_sync(
            Some("org.kde.KWin"),
            path,
            interface,
            method,
            args,
            None,
            gtk::gio::DBusCallFlags::NONE,
            WAIT_MS,
            None::<&gtk::gio::Cancellable>,
        )
        .map_err(|e| e.to_string())
    }

    /// The tags a run waits on, and the places KWin's scripts reported under them; a wake for whoever
    /// waits on one. A report under a tag no run waits on (a late one, its run given up) is dropped.
    /// And each window's watch (`start_watch`), by label, and the place its watch last reported.
    #[derive(Default)]
    struct Reports {
        waiting: Vec<String>,
        heard: Vec<(String, super::Place)>,
        watches: Vec<(String, Watch)>,
        places: Vec<(String, super::Place)>,
        turns: super::Generations,
    }
    static REPORTS: std::sync::Mutex<Reports> = std::sync::Mutex::new(Reports {
        waiting: Vec::new(),
        heard: Vec::new(),
        watches: Vec::new(),
        places: Vec::new(),
        turns: super::Generations(Vec::new()),
    });

    /// A window's watch: the tag its script reports under, and the window told (its script's name in
    /// KWin is the window's, `watch_plugin`).
    struct Watch {
        tag: String,
        window: tauri::WebviewWindow,
    }

    /// A new turn for window `label`'s watch (`Generations`).
    pub fn bump(label: &str) -> u64 {
        crate::session::lock(&REPORTS).turns.bump(label)
    }

    /// Whether turn `n` is still window `label`'s latest.
    pub fn current(label: &str, n: u64) -> bool {
        crate::session::lock(&REPORTS).turns.current(label, n)
    }
    /// The runs' numbers (`report_tag`), across every window.
    static RUNS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    static HEARD: std::sync::Condvar = std::sync::Condvar::new();
    /// The object KWin reports to, served once on the session bus connection.
    static SERVED: std::sync::OnceLock<Result<(), String>> = std::sync::OnceLock::new();

    #[cfg(test)]
    pub(super) const GEOMETRY_XML_FOR_TESTS: &str = GEOMETRY_XML;
    const GEOMETRY_XML: &str = r#"<node><interface name="org.termpaper.Geometry"><method name="Report"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/></method></interface></node>"#;

    /// KWin's name on the session bus, as last asked (`from_kwin`).
    static KWIN_OWNER: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

    /// Whether `sender` is KWin: the owner of org.kde.KWin as last known (`watch_owner`: asked once when
    /// the object is first served, then followed by NameOwnerChanged). No bus call here: a flood of
    /// reports from another process costs a comparison each.
    fn from_kwin(sender: Option<&str>) -> bool {
        let Some(sender) = sender else { return false };
        crate::session::lock(&KWIN_OWNER).as_deref() == Some(sender)
    }

    /// KWin's name on `bus`, asked once (off the main thread: `serve` runs on a job's), then followed
    /// through NameOwnerChanged (KWin started again), which the main loop delivers.
    fn watch_owner(bus: &gtk::gio::DBusConnection) {
        let asked = bus
            .call_sync(
                Some("org.freedesktop.DBus"),
                "/org/freedesktop/DBus",
                "org.freedesktop.DBus",
                "GetNameOwner",
                Some(&("org.kde.KWin",).to_variant()),
                None,
                gtk::gio::DBusCallFlags::NONE,
                WAIT_MS,
                None::<&gtk::gio::Cancellable>,
            )
            .ok()
            .and_then(|v| v.child_value(0).get::<String>());
        *crate::session::lock(&KWIN_OWNER) = asked;
        #[allow(deprecated)]
        let _ = bus.signal_subscribe(
            Some("org.freedesktop.DBus"),
            Some("org.freedesktop.DBus"),
            Some("NameOwnerChanged"),
            Some("/org/freedesktop/DBus"),
            Some("org.kde.KWin"),
            gtk::gio::DBusSignalFlags::NONE,
            |_, _, _, _, _, params| {
                if let Some((name, _old, new)) = params.get::<(String, String, String)>() {
                    if name == "org.kde.KWin" {
                        *crate::session::lock(&KWIN_OWNER) = (!new.is_empty()).then_some(new);
                    }
                }
            },
        );
    }

    /// One Report, from KWin alone (`from_kwin`: another process on the bus could otherwise move a
    /// background): kept under its token while a run waits on it, or as a watched window's place.
    fn heard(sender: Option<&str>, params: &Variant) {
        if !from_kwin(sender) {
            return;
        }
        let Some((token, x, y, w, h)) = params.get::<(String, String, String, String, String)>()
        else {
            return;
        };
        let n = |s: &str| s.parse::<f64>().ok();
        if let (Some(x), Some(y), Some(width), Some(height)) = (n(&x), n(&y), n(&w), n(&h)) {
            let mut reports = crate::session::lock(&REPORTS);
            // A watch's: kept as the window's place, and the window told (outside the lock).
            if let Some((label, watch)) = reports.watches.iter().find(|(_, w)| w.tag == token) {
                let (label, window) = (label.clone(), watch.window.clone());
                let place = super::Place {
                    x,
                    y,
                    width,
                    height,
                };
                reports.places.retain(|(l, _)| *l != label);
                reports.places.push((label, place));
                HEARD.notify_all();
                drop(reports);
                crate::screen_space::tell(&window);
                return;
            }
            if reports.waiting.contains(&token) {
                reports.heard.push((
                    token,
                    super::Place {
                        x,
                        y,
                        width,
                        height,
                    },
                ));
                HEARD.notify_all();
            }
        }
    }

    /// Serves `GEOMETRY_PATH` on `bus`: each Report kept under its token. Its calls are answered on
    /// the main loop's thread (GTK's), not the waiting one.
    fn serve(bus: &gtk::gio::DBusConnection) -> Result<(), String> {
        SERVED
            .get_or_init(|| {
                let info =
                    gtk::gio::DBusNodeInfo::for_xml(GEOMETRY_XML).map_err(|e| e.to_string())?;
                let interface = info
                    .lookup_interface(super::GEOMETRY_INTERFACE)
                    .ok_or("no interface in the XML")?;
                watch_owner(bus);
                register(bus, super::GEOMETRY_PATH, &interface, heard).map(|_| ())
            })
            .clone()
    }

    /// `object` served on `bus` with GLib's own table of calls, each method call given to `on_call` and
    /// answered with nothing. Not gio's `register_object`: that is GLib's `..._with_closures`, which
    /// kept every call's GDBusMethodInvocation, and the message in it (GLib before 2.84; fixed only in
    /// its `..._with_closures2`): Termpaper's main process kept each KWin report, about 1 KB, 28 a
    /// minute in the soak (heaptrack: GDBusMessages parsed and never freed). Here the invocation the
    /// call is given (GLib's: transfer full) is answered, which takes it.
    pub(super) fn register(
        bus: &gtk::gio::DBusConnection,
        object: &str,
        interface: &gtk::gio::DBusInterfaceInfo,
        on_call: fn(Option<&str>, &Variant),
    ) -> Result<u32, String> {
        use gtk::gio::ffi;
        use gtk::glib::translate::{from_glib_full, from_glib_none, ToGlibPtr};
        use std::ffi::{c_char, c_void};

        unsafe extern "C" fn method_call(
            _bus: *mut ffi::GDBusConnection,
            sender: *const c_char,
            _object: *const c_char,
            _interface: *const c_char,
            _method: *const c_char,
            params: *mut gtk::glib::ffi::GVariant,
            invocation: *mut ffi::GDBusMethodInvocation,
            on_call: *mut c_void,
        ) {
            // SAFETY: `on_call` is the `fn` pointer `register` gave GLib as the user data, cast back to
            // its own type; GLib passes `params` (borrowed) and `invocation` (transfer full) valid for
            // the call, and `sender` null or a NUL-terminated string.
            let on_call: fn(Option<&str>, &Variant) = std::mem::transmute(on_call);
            let params: Variant = from_glib_none(params);
            let sender = (!sender.is_null())
                .then(|| std::ffi::CStr::from_ptr(sender).to_str().ok())
                .flatten();
            // A panic must not cross into C; the call is answered whatever happened.
            let _ = std::panic::catch_unwind(|| on_call(sender, &params));
            #[cfg(test)]
            finished::watch(invocation.cast());
            ffi::g_dbus_method_invocation_return_value(invocation, std::ptr::null_mut());
        }
        struct Table(ffi::GDBusInterfaceVTable);
        // Only function pointers and nulls: the same from every thread.
        unsafe impl Sync for Table {}
        static TABLE: Table = Table(ffi::GDBusInterfaceVTable {
            method_call: Some(method_call),
            get_property: None,
            set_property: None,
            padding: [std::ptr::null_mut(); 8],
        });
        let path = std::ffi::CString::new(object).map_err(|e| e.to_string())?;
        let mut error = std::ptr::null_mut();
        // SAFETY: every pointer is valid for the call (GLib copies the path and refs the interface);
        // TABLE is static and `on_call` a plain fn pointer, so both outlive the registration.
        let id = unsafe {
            ffi::g_dbus_connection_register_object(
                bus.to_glib_none().0,
                path.as_ptr(),
                interface.to_glib_none().0,
                &TABLE.0,
                on_call as *mut c_void,
                None,
                &mut error,
            )
        };
        if error.is_null() {
            Ok(id)
        } else {
            // SAFETY: GLib set `error` to a GError it hands over (transfer full).
            Err(unsafe { from_glib_full::<_, gtk::glib::Error>(error) }.to_string())
        }
    }

    /// How long one run of a script has for KWin's report, and how many runs there are: the window's
    /// new title may reach KWin only after the first.
    const REPORT_WAIT: std::time::Duration = std::time::Duration::from_millis(300);
    const TRIES: u32 = 8;

    /// Runs the script `text` makes for this connection's name and a run's number (a read or a move,
    /// which reports the window with `token` to `GEOMETRY_PATH` under the run's tag), in `file`, again
    /// until KWin reports: the place reported and the runs it took. Only the run's own report is
    /// taken; one of a run given up is dropped as it comes.
    pub fn ask(
        file: &std::path::Path,
        plugin: &str,
        token: &str,
        text: impl Fn(&str, u64) -> String,
    ) -> Result<(super::Place, u32), String> {
        let bus =
            gtk::gio::bus_get_sync(gtk::gio::BusType::Session, None::<&gtk::gio::Cancellable>)
                .map_err(|e| e.to_string())?;
        serve(&bus)?;
        let service = bus.unique_name().ok_or("no name on the session bus")?;
        for tries in 1..=TRIES {
            let n = RUNS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let tag = super::report_tag(token, n);
            std::fs::write(file, text(&service, n)).map_err(|e| e.to_string())?;
            crate::session::lock(&REPORTS).waiting.push(tag.clone());
            let ran = run(file, plugin);
            // callDBus is KWin's own message, sent as the script runs: a moment to arrive.
            let mut reports = crate::session::lock(&REPORTS);
            let until = std::time::Instant::now() + REPORT_WAIT;
            let heard = loop {
                if ran.is_err() {
                    break None;
                }
                if let Some(i) = reports.heard.iter().position(|(t, _)| *t == tag) {
                    break Some(reports.heard.remove(i).1);
                }
                let left = until.saturating_duration_since(std::time::Instant::now());
                if left.is_zero() {
                    break None;
                }
                reports = HEARD
                    .wait_timeout(reports, left)
                    .unwrap_or_else(|p| p.into_inner())
                    .0;
            };
            reports.waiting.retain(|t| *t != tag);
            reports.heard.retain(|(t, _)| *t != tag);
            drop(reports);
            ran?;
            if let Some(place) = heard {
                return Ok((place, tries));
            }
        }
        Err(format!(
            "KWin did not find the window in {TRIES} runs (its title without the token)"
        ))
    }

    /// Loads, runs and unloads `script` (in `file`) in KWin; what failed, if anything.
    pub fn run(file: &std::path::Path, plugin: &str) -> Result<(), String> {
        let ran = run_kept(file, plugin);
        // Its work is done as run returns; unloaded whatever happened.
        unload(plugin);
        ran
    }

    /// Unloads script `plugin` from KWin, if it is loaded.
    fn unload(plugin: &str) {
        let Ok(bus) =
            gtk::gio::bus_get_sync(gtk::gio::BusType::Session, None::<&gtk::gio::Cancellable>)
        else {
            return;
        };
        let _ = call(
            &bus,
            "/Scripting",
            "org.kde.kwin.Scripting",
            "unloadScript",
            Some(&(plugin.to_string(),).to_variant()),
        );
    }

    /// Whether KWin has script `plugin` loaded (None: it did not say).
    fn loaded(plugin: &str) -> Option<bool> {
        let bus =
            gtk::gio::bus_get_sync(gtk::gio::BusType::Session, None::<&gtk::gio::Cancellable>)
                .ok()?;
        call(
            &bus,
            "/Scripting",
            "org.kde.kwin.Scripting",
            "isScriptLoaded",
            Some(&(plugin.to_string(),).to_variant()),
        )
        .ok()?
        .child_value(0)
        .get::<bool>()
    }

    /// The list of the watch scripts loaded in this session's KWin, by every Termpaper (its lines are
    /// their names, `watch_plugin`): written before a script is loaded and after it is unloaded, so a
    /// start can unload what an ended Termpaper left (`clean_stale`). In the session's runtime folder,
    /// which goes with the session (and KWin with it), and is this user's alone; without one there is
    /// no list (a shared folder's could be another user's), and a script's own unloading when its
    /// window goes covers a crash. Changed under an exclusive lock of the file.
    fn list_path() -> Option<std::path::PathBuf> {
        std::env::var_os("XDG_RUNTIME_DIR")
            .map(std::path::PathBuf::from)
            .filter(|d| d.is_dir())
            .map(|d| d.join("termpaper-kwin-watches"))
    }

    /// The list's names given to `change`, and what it gives back written in their place.
    fn change_list(change: impl FnOnce(Vec<String>) -> Vec<String>) {
        use std::io::{Read, Seek, Write};
        use std::os::fd::AsRawFd;
        let Some(path) = list_path() else { return };
        let Ok(mut file) = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)
        else {
            return;
        };
        // SAFETY: flock on the open file's own descriptor, which lives as long as `file`.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) } != 0 {
            crate::applog::warn("kwin: the watch list was not locked: left as it is");
            return;
        }
        let mut text = String::new();
        let _ = file.read_to_string(&mut text);
        let names = change(
            text.lines()
                .map(str::to_string)
                .filter(|l| !l.is_empty())
                .collect(),
        );
        let mut out = names.join("\n");
        if !out.is_empty() {
            out.push('\n');
        }
        let written = file
            .set_len(0)
            .and_then(|_| file.rewind())
            .and_then(|_| file.write_all(out.as_bytes()));
        if let Err(e) = written {
            crate::applog::warn(&format!("kwin: the watch list was not written ({e})"));
        }
        // SAFETY: as above; closing the file would release the lock too.
        unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_UN) };
    }

    fn list_add(plugin: &str) {
        change_list(|mut names| {
            if !names.iter().any(|n| n == plugin) {
                names.push(plugin.to_string());
            }
            names
        });
    }

    fn list_remove(plugin: &str) {
        change_list(|names| names.into_iter().filter(|n| n != plugin).collect());
    }

    /// Unloads watch script `plugin` and takes it off the list. Now: a bus call or two.
    pub fn unload_watch(plugin: &str) {
        unload(plugin);
        list_remove(plugin);
    }

    /// Whether window `label` has a watch (started or starting).
    pub fn watching(label: &str) -> bool {
        crate::session::lock(&REPORTS)
            .watches
            .iter()
            .any(|(l, _)| l == label)
    }

    /// Where window `label`'s watch last reported it.
    pub fn watched(label: &str) -> Option<super::Place> {
        crate::session::lock(&REPORTS)
            .places
            .iter()
            .find(|(l, _)| l == label)
            .map(|(_, p)| *p)
    }

    /// Window `label`'s watch stops being heard: its reports go nowhere, its place is forgotten. Its
    /// script is unloaded by the off's turn (`super::watch`) or the window's end (`end_watch`).
    pub fn stop_watch(label: &str) {
        let mut reports = crate::session::lock(&REPORTS);
        reports.watches.retain(|(l, _)| l != label);
        reports.places.retain(|(l, _)| l != label);
    }

    /// Window `label` is gone: its watch ends and its script is unloaded now, before the process can
    /// end (its last window gone). On the main thread: a bus call, which KWin answers at once.
    pub fn end_watch(label: &str) {
        let had = {
            let mut reports = crate::session::lock(&REPORTS);
            let had = reports.watches.iter().any(|(l, _)| l == label);
            // Its turns forgotten: no start or stop in flight is current any more.
            reports.watches.retain(|(l, _)| l != label);
            reports.places.retain(|(l, _)| l != label);
            reports.turns.forget(label);
            had
        };
        if had {
            unload_watch(&super::watch_plugin(std::process::id(), label));
        }
    }

    /// Every watch script of this process, unloaded now and taken off the list (its end): the windows
    /// that were watched.
    pub fn unload_all() -> Vec<String> {
        let me = std::process::id();
        let labels: Vec<String> = {
            let mut reports = crate::session::lock(&REPORTS);
            let labels = reports.watches.iter().map(|(l, _)| l.clone()).collect();
            reports.watches.clear();
            reports.places.clear();
            labels
        };
        // And any on the list for this process (one still starting).
        let mut plugins: Vec<String> = labels.iter().map(|l| super::watch_plugin(me, l)).collect();
        let prefix = format!("{}{me}-", super::WATCH_PREFIX);
        change_list(|names| {
            for n in &names {
                if n.starts_with(&prefix) && !plugins.contains(n) {
                    plugins.push(n.clone());
                }
            }
            names
                .into_iter()
                .filter(|n| !n.starts_with(&prefix))
                .collect()
        });
        for plugin in &plugins {
            unload(plugin);
        }
        if !plugins.is_empty() {
            crate::applog::info(&format!(
                "kwin: {} watch script(s) unloaded as Termpaper ends",
                plugins.len()
            ));
        }
        labels
    }

    /// Whether process `pid` is a running Termpaper.
    fn termpaper_alive(pid: u32) -> bool {
        std::fs::read_to_string(format!("/proc/{pid}/comm"))
            .is_ok_and(|c| c.trim_end().starts_with("termpaper"))
    }

    /// Whether the start-up cleanup (`clean_stale`) is done: no watch is loaded before it, or it could
    /// take this process's new script for an earlier one's with the same pid.
    static CLEANED: std::sync::Mutex<bool> = std::sync::Mutex::new(false);
    static CLEANED_NOW: std::sync::Condvar = std::sync::Condvar::new();
    /// How long a watch waits for the cleanup at most (a few bus calls).
    const CLEAN_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

    fn cleaned() {
        *crate::session::lock(&CLEANED) = true;
        CLEANED_NOW.notify_all();
    }

    /// Waits for the start-up cleanup, CLEAN_WAIT at most (then goes on: logged).
    fn wait_cleaned() {
        let done = crate::session::lock(&CLEANED);
        let (done, waited) = CLEANED_NOW
            .wait_timeout_while(done, CLEAN_WAIT, |done| !*done)
            .unwrap_or_else(|p| p.into_inner());
        if !*done && waited.timed_out() {
            crate::applog::warn(
                "kwin: the start-up cleanup of watch scripts did not finish; a watch starts anyway",
            );
        }
    }

    /// The watch scripts an ended Termpaper left loaded (the list's, `stale_watches`), unloaded and
    /// taken off the list. Logged.
    pub fn clean_stale() {
        clean_stale_now();
        cleaned();
    }

    fn clean_stale_now() {
        let own: Vec<String> = {
            let reports = crate::session::lock(&REPORTS);
            reports
                .watches
                .iter()
                .map(|(l, _)| super::watch_plugin(std::process::id(), l))
                .collect()
        };
        let mut stale = Vec::new();
        change_list(|names| {
            let (gone, kept) =
                super::stale_watches(&names.join("\n"), std::process::id(), &own, termpaper_alive);
            stale = gone;
            kept
        });
        let mut unloaded = 0;
        for plugin in &stale {
            if loaded(plugin) == Some(true) {
                unload(plugin);
                unloaded += 1;
            }
        }
        if !stale.is_empty() {
            crate::applog::info(&format!(
                "kwin: {} watch script(s) of an ended Termpaper on the list, {unloaded} still loaded and unloaded",
                stale.len()
            ));
        }
    }

    /// Starts `window`'s watch, turn `turn`: the script `text` makes for this connection's name and a
    /// tag of its own (`watch_script`, for the window with `token`), in `file`, loaded in KWin as
    /// `plugin` (the window's one name: whatever had it is unloaded first, so a window never has two)
    /// and left loaded; run again until KWin reports the window: the runs it took. A turn that is no
    /// longer the window's latest (an off, or the window gone, since) loads nothing, or unloads what it
    /// loaded.
    pub fn start_watch(
        file: &std::path::Path,
        plugin: &str,
        token: &str,
        window: tauri::WebviewWindow,
        turn: u64,
        text: impl Fn(&str, &str) -> String,
    ) -> Result<u32, String> {
        let label = window.label().to_string();
        wait_cleaned();
        let bus =
            gtk::gio::bus_get_sync(gtk::gio::BusType::Session, None::<&gtk::gio::Cancellable>)
                .map_err(|e| e.to_string())?;
        serve(&bus)?;
        let service = bus.unique_name().ok_or("no name on the session bus")?;
        let ended = || Err("the watch ended as it started".to_string());
        for tries in 1..=TRIES {
            if !current(&label, turn) {
                return ended();
            }
            let n = RUNS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let tag = format!("{}w", super::report_tag(token, n));
            std::fs::write(file, text(&service, &tag)).map_err(|e| e.to_string())?;
            unload(plugin);
            list_add(plugin);
            {
                let mut reports = crate::session::lock(&REPORTS);
                reports.watches.retain(|(l, _)| *l != label);
                reports.places.retain(|(l, _)| *l != label);
                reports.watches.push((
                    label.clone(),
                    Watch {
                        tag: tag.clone(),
                        window: window.clone(),
                    },
                ));
            }
            let ran = run_kept(file, plugin);
            let mut reports = crate::session::lock(&REPORTS);
            let until = std::time::Instant::now() + REPORT_WAIT;
            let heard = loop {
                if ran.is_err() {
                    break false;
                }
                if reports.places.iter().any(|(l, _)| *l == label) {
                    break true;
                }
                let left = until.saturating_duration_since(std::time::Instant::now());
                if left.is_zero() {
                    break false;
                }
                reports = HEARD
                    .wait_timeout(reports, left)
                    .unwrap_or_else(|p| p.into_inner())
                    .0;
            };
            let still = reports.turns.current(&label, turn);
            if heard && still {
                return Ok(tries);
            }
            reports
                .watches
                .retain(|(l, w)| !(*l == label && w.tag == tag));
            drop(reports);
            unload_watch(plugin);
            ran?;
            if !still {
                return ended();
            }
        }
        Err(format!(
            "KWin did not find the window in {TRIES} runs (its title without the token)"
        ))
    }

    /// Loads and runs `script` (in `file`) in KWin and leaves it loaded (unloaded if it did not run);
    /// what failed, if anything.
    fn run_kept(file: &std::path::Path, plugin: &str) -> Result<(), String> {
        let bus =
            gtk::gio::bus_get_sync(gtk::gio::BusType::Session, None::<&gtk::gio::Cancellable>)
                .map_err(|e| e.to_string())?;
        let path = file.to_string_lossy().into_owned();
        let loaded = call(
            &bus,
            "/Scripting",
            "org.kde.kwin.Scripting",
            "loadScript",
            Some(&(path, plugin.to_string()).to_variant()),
        )?;
        let id = loaded
            .child_value(0)
            .get::<i32>()
            .ok_or("loadScript gave no id")?;
        // KWin 6's object for it, else KWin 5's.
        let ran = call(
            &bus,
            &format!("/Scripting/Script{id}"),
            "org.kde.kwin.Script",
            "run",
            None,
        )
        .or_else(|_| call(&bus, &format!("/{id}"), "org.kde.kwin.Script", "run", None));
        if ran.is_err() {
            unload(plugin);
        }
        ran.map(|_| ())
    }

    /// Tests': how many method invocations watched have been finalized.
    #[cfg(test)]
    pub(super) mod finished {
        use std::sync::atomic::{AtomicUsize, Ordering};
        pub static COUNT: AtomicUsize = AtomicUsize::new(0);
        unsafe extern "C" fn gone(
            _: *mut std::ffi::c_void,
            _: *mut gtk::glib::gobject_ffi::GObject,
        ) {
            COUNT.fetch_add(1, Ordering::SeqCst);
        }
        pub fn watch(object: *mut gtk::glib::gobject_ffi::GObject) {
            // SAFETY: `object` is the live invocation GLib just gave the call; `gone` holds no data.
            unsafe {
                gtk::glib::gobject_ffi::g_object_weak_ref(object, Some(gone), std::ptr::null_mut())
            };
        }
    }
}

/// How long KWin is given to apply a move before the window is read back, and how many moves.
#[cfg(target_os = "linux")]
const SETTLE: std::time::Duration = std::time::Duration::from_millis(300);
#[cfg(target_os = "linux")]
const MOVES: u32 = 4;

/// Whether `at` is `place` (within a pixel).
#[cfg(any(target_os = "linux", test))]
fn arrived(at: &Place, place: &Place) -> bool {
    (at.x - place.x).abs() <= 1.0
        && (at.y - place.y).abs() <= 1.0
        && (at.width - place.width).abs() <= 1.0
        && (at.height - place.height).abs() <= 1.0
}

/// Where KWin has this window's client area, the page's top left and its size (logical px,
/// `client_place`); null where it cannot be read. A drag across windows on KDE's Wayland, where no window
/// knows its place and a mouse event's screen point is its own surface's: the window dragged from puts the
/// pointer on the screen by it, and each window under the drag finds the pointer in its page by it
/// (src/drag-screen.ts).
#[tauri::command]
pub async fn window_kwin_client(window: tauri::WebviewWindow) -> Option<serde_json::Value> {
    #[cfg(target_os = "linux")]
    {
        let label = window.label().to_string();
        let place = client_place(&window).await;
        if place.is_none() && here() {
            crate::applog::warn(&format!("kwin: window {label}'s client area not read"));
        }
        place.map(|p| serde_json::json!(p))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window;
        None
    }
}

/// Where the pointer is on the screen, as KWin has it (logical px), where KWin can be asked (`here`);
/// None elsewhere or on a failure (logged). For a torn-off tab's new window (tab-manager.ts).
#[tauri::command]
pub async fn kwin_cursor() -> Option<serde_json::Value> {
    #[cfg(target_os = "linux")]
    {
        if !here() {
            return None;
        }
        let asked = tauri::async_runtime::spawn_blocking(|| {
            static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let token = format!(
                "cursor{}x{}",
                std::process::id(),
                N.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            );
            let file = std::env::temp_dir().join(format!("termpaper-kwin-{token}.js"));
            let plugin = format!("termpaper-{token}");
            let got = linux::ask(&file, &plugin, &token, |service, run| {
                cursor_script(&token, run, service)
            });
            let _ = std::fs::remove_file(&file);
            got
        })
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);
        match asked {
            Ok((at, _)) => Some(serde_json::json!({ "x": at.x, "y": at.y })),
            Err(e) => {
                crate::applog::warn(&format!("kwin: the pointer's place not read ({e})"));
                None
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    None
}

/// Puts window `window` at `place` through KWin, where `wanted` says KWin can: true if KWin was asked
/// (whether the window moved is KWin's), false where it was not (not KDE on Wayland, no bus, a
/// failure: logged). Its title holds a token for the moment it takes.
#[tauri::command]
pub async fn window_place(
    window: tauri::WebviewWindow,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> bool {
    #[cfg(target_os = "linux")]
    {
        if !here() {
            return false;
        }
        let place = Place {
            x,
            y,
            width,
            height,
        };
        let label = window.label().to_string();
        let done = with_token(&window, move |token| {
            let file = std::env::temp_dir().join(format!("termpaper-kwin-{token}.js"));
            let read_file = std::env::temp_dir().join(format!("termpaper-kwin-read-{token}.js"));
            let plugin = format!("termpaper-place-{token}");
            let read_plugin = format!("termpaper-read-{token}");
            let pid = std::process::id();
            // Moved, then read back once KWin has applied it; moved again while it is not there.
            let mut seen = Vec::new();
            let mut last = Err(String::new());
            for _ in 0..MOVES {
                if let Err(e) = linux::ask(&file, &plugin, &token, |service, run| {
                    script(&token, run, pid, place, service)
                }) {
                    last = Err(e);
                    break;
                }
                std::thread::sleep(SETTLE);
                match linux::ask(&read_file, &read_plugin, &token, |service, run| {
                    read_script(&token, run, pid, service, false)
                }) {
                    Ok((at, _)) => {
                        seen.push(format!(
                            "{:.0},{:.0} {:.0}x{:.0}",
                            at.x, at.y, at.width, at.height
                        ));
                        let there = arrived(&at, &place);
                        last = Ok(at);
                        if there {
                            break;
                        }
                    }
                    Err(e) => {
                        last = Err(e);
                        break;
                    }
                }
            }
            let _ = std::fs::remove_file(&file);
            let _ = std::fs::remove_file(&read_file);
            last.map(|at| (at, seen))
        })
        .await;
        match done {
            Ok((at, seen)) => {
                let there = arrived(&at, &place);
                crate::applog::log(
                    if there {
                        crate::applog::Level::Info
                    } else {
                        crate::applog::Level::Warn
                    },
                    &format!(
                    "kwin: placed window {label} at {x:.0},{y:.0} {width:.0}x{height:.0}: {} (read back after each move: {})",
                    if there { "there" } else { "NOT there" },
                    seen.join("; ")
                ));
                true
            }
            Err(e) => {
                crate::applog::warn(&format!(
                    "kwin: window {label} not placed (KWin's scripting: {e})"
                ));
                false
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (window, x, y, width, height);
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The object KWin reports to answers each call and keeps nothing: every call's method invocation
    /// is finalized (gio's `register_object`, GLib's `..._with_closures`, kept them all). Over a
    /// peer-to-peer connection, so no session bus is needed.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_report_served_keeps_no_call() {
        use gtk::gio;
        use gtk::gio::prelude::*;
        use gtk::glib;
        use std::sync::atomic::Ordering;
        const CALLS: usize = 200;
        let context = glib::MainContext::new();
        let main_loop = glib::MainLoop::new(Some(&context), false);
        let (ready, address) = std::sync::mpsc::channel();
        let looping = main_loop.clone();
        let serving = std::thread::spawn(move || {
            let context = looping.context();
            context
                .with_thread_default(|| {
                    let dir = std::env::temp_dir();
                    let server = gio::DBusServer::new_sync(
                        &format!("unix:tmpdir={}", dir.display()),
                        gio::DBusServerFlags::NONE,
                        &gio::dbus_generate_guid(),
                        None,
                        None::<&gio::Cancellable>,
                    )
                    .expect("a server");
                    // The server's side of each connection, kept: GLib leaves holding it to the handler.
                    let kept = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
                    let keep = kept.clone();
                    server.connect_new_connection(move |_, conn| {
                        keep.borrow_mut().push(conn.clone());
                        let info =
                            gio::DBusNodeInfo::for_xml(linux::GEOMETRY_XML_FOR_TESTS).unwrap();
                        let interface = info.lookup_interface(GEOMETRY_INTERFACE).unwrap();
                        linux::register(conn, GEOMETRY_PATH, &interface, |_, _| {}).unwrap();
                        true
                    });
                    server.start();
                    ready.send(server.client_address().to_string()).unwrap();
                    looping.run();
                    server.stop();
                })
                .unwrap();
        });
        let address = address.recv().unwrap();
        let client = gio::DBusConnection::for_address_sync(
            &address,
            gio::DBusConnectionFlags::AUTHENTICATION_CLIENT,
            None,
            None::<&gio::Cancellable>,
        )
        .expect("a connection");
        let before = linux::finished::COUNT.load(Ordering::SeqCst);
        for i in 0..CALLS {
            let args = (
                format!("t{i}"),
                "1".to_string(),
                "2".to_string(),
                "3".to_string(),
                "4".to_string(),
            );
            client
                .call_sync(
                    None,
                    GEOMETRY_PATH,
                    GEOMETRY_INTERFACE,
                    "Report",
                    Some(&args.to_variant()),
                    None,
                    gio::DBusCallFlags::NONE,
                    3000,
                    None::<&gio::Cancellable>,
                )
                .expect("an answer");
        }
        // The last answer may still be on its way out of the server's loop.
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while linux::finished::COUNT.load(Ordering::SeqCst) - before < CALLS
            && std::time::Instant::now() < until
        {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let _ = client.close_sync(None::<&gio::Cancellable>);
        main_loop.quit();
        serving.join().unwrap();
        assert_eq!(
            linux::finished::COUNT.load(Ordering::SeqCst) - before,
            CALLS
        );
    }

    #[test]
    fn the_cursor_script_reports_kwins_pointer_under_its_runs_tag() {
        let text = cursor_script("ab-12", 7, ":1.42");
        assert!(text.contains("workspace.cursorPos"));
        assert!(text.contains(&format!("\"Report\", \"{}\"", report_tag("ab-12", 7))));
        assert!(text.contains("callDBus(\":1.42\""));
        assert!(text.contains("String(at.x), String(at.y), \"0\", \"0\""));
    }

    #[test]
    fn kwin_is_asked_only_on_kde_wayland_with_a_session_bus() {
        let bus = Some("unix:path=/run/user/1000/bus");
        assert!(wanted(Some("wayland-0"), None, Some("KDE"), bus));
        assert!(wanted(
            Some("wayland-0"),
            Some("wayland"),
            Some("ubuntu:KDE"),
            bus
        ));
        assert!(!wanted(None, None, Some("KDE"), bus), "X11");
        assert!(
            !wanted(Some("wayland-0"), Some("x11"), Some("KDE"), bus),
            "GDK on X11"
        );
        assert!(
            !wanted(Some("wayland-0"), None, Some("GNOME"), bus),
            "not KDE"
        );
        assert!(
            !wanted(Some("wayland-0"), None, Some("KDE"), None),
            "no bus"
        );
        assert!(!wanted(Some("wayland-0"), None, Some("KDE"), Some(NO_BUS)));
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn the_made_up_bus_is_sessionbus_own() {
        assert_eq!(NO_BUS, crate::sessionbus::NO_BUS_ADDRESS);
    }

    #[test]
    fn a_window_has_arrived_within_a_pixel_of_its_place_and_size() {
        let place = Place {
            x: 546.0,
            y: 255.0,
            width: 760.0,
            height: 480.0,
        };
        assert!(arrived(&place, &place));
        assert!(arrived(&Place { x: 547.0, ..place }, &place));
        // Where KWin had it before the move applied (the Linux test machine, hand check 6): not there.
        assert!(!arrived(
            &Place {
                x: 506.0,
                y: 234.0,
                width: 900.0,
                height: 600.0
            },
            &place
        ));
        assert!(!arrived(
            &Place {
                width: 900.0,
                ..place
            },
            &place
        ));
    }

    #[test]
    fn the_read_script_reports_only_this_process_window_with_the_token() {
        let s = read_script("ab12\"; evil()", 7, 4242, ":1.95\"); x()", false);
        assert!(s.contains("w.pid !== 4242"), "{s}");
        assert!(s.contains(r#"indexOf("ab12evil")"#), "{s}");
        // Under its run's tag: a late report of another run is never taken for this one.
        assert!(s.contains(r#"callDBus(":1.95x", "/org/termpaper/Geometry", "org.termpaper.Geometry", "Report", "ab12evilr7","#), "{s}");
        assert!(!s.contains("keepAbove"), "{s}");
        assert!(read_script("ab12", 8, 4242, ":1.95", true).contains("w.keepAbove = true;"));
        assert_ne!(report_tag("ab12", 7), report_tag("ab12", 8));
        assert!(
            s.contains(
                "String(frame.x), String(frame.y), String(client.width), String(client.height)"
            ),
            "{s}"
        );
    }

    #[test]
    fn the_script_moves_only_this_process_window_with_the_token_and_reports_it() {
        let s = script(
            "ab12\"; evil()",
            3,
            4242,
            Place {
                x: 10.4,
                y: 20.0,
                width: 800.0,
                height: 600.6,
            },
            ":1.95\"); x()",
        );
        assert!(s.contains(r#"callDBus(":1.95x", "/org/termpaper/Geometry", "org.termpaper.Geometry", "Report", "ab12evilr3","#), "{s}");
        assert!(s.contains("w.pid !== 4242"), "{s}");
        // The token is letters and digits only: nothing breaks out of its string.
        assert!(s.contains(r#"indexOf("ab12evil")"#), "{s}");
        assert!(
            s.contains("x: 10, y: 20, width: 800 + dw, height: 601 + dh"),
            "{s}"
        );
    }

    #[test]
    fn the_watch_script_reports_this_process_window_now_and_at_each_change() {
        let s = watch_script(
            "ab12\"; evil()",
            "ab12r9w\")",
            4242,
            ":1.95\"); x()",
            "termpaper-watch-4242-main\"",
        );
        assert!(s.contains("w.pid !== 4242"), "{s}");
        assert!(s.contains(r#"indexOf("ab12evil")"#), "{s}");
        assert!(s.contains(r#"callDBus(":1.95x", "/org/termpaper/Geometry", "org.termpaper.Geometry", "Report", "ab12r9w","#), "{s}");
        // The client area's place (the page's top left), not the frame's.
        assert!(
            s.contains("String(c.x), String(c.y), String(c.width), String(c.height)"),
            "{s}"
        );
        assert!(
            s.contains("w.frameGeometryChanged || w.geometryChanged"),
            "{s}"
        );
        assert!(s.contains("report();\n    return;"), "{s}");
        // No drag signals: the page draws the latest place at each frame.
        assert!(!s.contains("interactiveMoveResizeStarted"), "{s}");
        // It unloads itself, by its own name, when its window goes.
        assert!(
            s.contains("workspace.windowRemoved || workspace.clientRemoved"),
            "{s}"
        );
        assert!(
            s.contains(r#"if (gone === w) callDBus("org.kde.KWin", "/Scripting", "org.kde.kwin.Scripting", "unloadScript", "termpaper-watch-4242-main");"#),
            "{s}"
        );
    }

    #[test]
    fn a_watch_script_is_named_by_the_process_and_the_window() {
        assert_eq!(watch_plugin(4242, "main"), "termpaper-watch-4242-main");
        assert_eq!(
            watch_plugin(7, "termpaper-1795\"x"),
            "termpaper-watch-7-termpaper1795x"
        );
        assert_eq!(plugin_pid("termpaper-watch-4242-main"), Some(4242));
        assert_eq!(plugin_pid("termpaper-watch-4242-"), None);
        assert_eq!(plugin_pid("termpaper-read-abc"), None);
        assert_eq!(plugin_pid("termpaper-watch-x-main"), None);
    }

    #[test]
    fn a_start_unloads_what_ended_termpapers_left() {
        let list = "termpaper-watch-100-main\ntermpaper-watch-200-main\n\nsomething-else\ntermpaper-watch-300-w2\ntermpaper-watch-300-main\ntermpaper-watch-100-main\n";
        // 100 ended; 300 is this process (its main is its own, w2 an earlier process's with the pid).
        let (stale, kept) = stale_watches(list, 300, &["termpaper-watch-300-main".into()], |pid| {
            pid == 200
        });
        assert_eq!(
            stale,
            ["termpaper-watch-100-main", "termpaper-watch-300-w2"]
        );
        assert_eq!(
            kept,
            ["termpaper-watch-200-main", "termpaper-watch-300-main"]
        );
    }

    #[test]
    fn only_the_latest_turn_of_a_watch_acts() {
        let mut turns = Generations::default();
        // On, off, on before the first start ran: the first start and the off do nothing.
        let first = turns.bump("main");
        let off = turns.bump("main");
        let again = turns.bump("main");
        assert!(!turns.current("main", first));
        assert!(!turns.current("main", off));
        assert!(turns.current("main", again));
        // Another window's turns are its own.
        let other = turns.bump("w2");
        assert!(turns.current("w2", other) && turns.current("main", again));
        // A window gone: none of its turns acts.
        turns.forget("main");
        assert!(!turns.current("main", again));
        assert_eq!(turns.bump("main"), 1);
    }

    #[test]
    fn the_client_script_reports_the_client_area_place() {
        let s = client_script("ab12", 5, 4242, ":1.95");
        assert!(s.contains("w.pid !== 4242"), "{s}");
        assert!(
            s.contains("const c = w.clientGeometry || w.frameGeometry;"),
            "{s}"
        );
        assert!(s.contains(r#""Report", "ab12r5","#), "{s}");
    }

    /// The script as KWin is given it, for a check by hand (`--ignored --nocapture`).
    #[test]
    #[ignore]
    fn print_a_script() {
        println!(
            "{}",
            script(
                "nomatchtoken",
                0,
                1,
                Place {
                    x: 0.0,
                    y: 0.0,
                    width: 100.0,
                    height: 100.0
                },
                ":1.1"
            )
        );
    }
}
