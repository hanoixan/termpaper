//! The system clipboard, set and read by the harness: a program apart from Termpaper, so a paste in
//! Termpaper reads another program's text, as the user's does (harness.clipboardSet, harness.clipboardGet,
//! harness.clipboardRestore). Windows: PowerShell's Set-Clipboard and Get-Clipboard, with no console window.
//! macOS: pbcopy and pbpaste. Linux: the harness's own GTK clipboard, on its main thread (no clipboard tool
//! need be installed), the X11 display's where there is one beside Wayland (`board`). The first set keeps the
//! clipboard's text, which harness.clipboardRestore puts back (text only; on Linux the harness owns it
//! then, so it lasts until the harness quits).

use serde_json::{json, Value};
use std::sync::Mutex;
#[cfg(not(target_os = "linux"))]
use std::time::{Duration, Instant};

/// The clipboard's text before the first set: None before one, then its text (or None, none).
static SAVED: Mutex<Option<Option<String>>> = Mutex::new(None);

fn saved() -> std::sync::MutexGuard<'static, Option<Option<String>>> {
    SAVED.lock().unwrap_or_else(|e| e.into_inner())
}

/// Puts `text` on the clipboard (the text there first kept), and reads it back.
pub fn set(text: &str) -> Result<Value, String> {
    {
        let mut saved = saved();
        if saved.is_none() {
            *saved = Some(read()?);
        }
    }
    write(text)?;
    let back = read()?;
    if back.as_deref() != Some(text) {
        return Err(format!(
            "the clipboard reads back {back:?}, not what was set"
        ));
    }
    Ok(json!({ "set": text.chars().count(), "by": BY }))
}

/// The clipboard's text, as another program reads it.
pub fn get() -> Result<Value, String> {
    Ok(json!({ "text": read()? }))
}

/// The text the clipboard had before the first set, put back (nothing when it had none).
pub fn restore() -> Result<Value, String> {
    let before = saved().take();
    match before {
        Some(Some(text)) => {
            write(&text)?;
            Ok(json!({ "restored": true }))
        }
        _ => Ok(json!({ "restored": false })),
    }
}

/// How long a clipboard tool may take.
#[cfg(not(target_os = "linux"))]
const TOOL_WAIT: Duration = Duration::from_secs(10);

/// Runs `command` with `input` on its standard input, and gives its standard output; stopped (it is the
/// harness's own) if it takes longer than TOOL_WAIT.
#[cfg(not(target_os = "linux"))]
fn run(mut command: std::process::Command, input: Option<&str>) -> Result<String, String> {
    use std::io::{Read, Write};
    use std::process::Stdio;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    if let Some(input) = input {
        let mut stdin = child.stdin.take().ok_or("no stdin")?;
        stdin
            .write_all(input.as_bytes())
            .map_err(|e| e.to_string())?;
    }
    let until = Instant::now() + TOOL_WAIT;
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if Instant::now() >= until {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "the clipboard tool took over {} s",
                TOOL_WAIT.as_secs()
            ));
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let mut out = String::new();
    if let Some(mut o) = child.stdout.take() {
        let _ = o.read_to_string(&mut out);
    }
    if !status.success() {
        let mut err = String::new();
        if let Some(mut e) = child.stderr.take() {
            let _ = e.read_to_string(&mut err);
        }
        return Err(format!(
            "the clipboard tool failed ({status}): {}",
            err.trim()
        ));
    }
    Ok(out)
}

#[cfg(windows)]
const BY: &str = "Set-Clipboard";

#[cfg(windows)]
fn powershell(script: &str) -> std::process::Command {
    let mut c = std::process::Command::new("powershell.exe");
    c.args(["-NoProfile", "-NonInteractive", "-Command", script]);
    c
}

#[cfg(windows)]
fn write(text: &str) -> Result<(), String> {
    // The text from the standard input, as UTF-8, without a line ending added.
    let script = "[Console]::InputEncoding = [Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())";
    run(powershell(script), Some(text)).map(|_| ())
}

#[cfg(windows)]
fn read() -> Result<Option<String>, String> {
    let script = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; $t = Get-Clipboard -Raw; if ($null -ne $t) { [Console]::Out.Write('T' + $t) }";
    let out = run(powershell(script), None)?;
    Ok(out.strip_prefix('T').map(str::to_string))
}

#[cfg(target_os = "macos")]
const BY: &str = "pbcopy";

#[cfg(target_os = "macos")]
fn write(text: &str) -> Result<(), String> {
    run(std::process::Command::new("pbcopy"), Some(text)).map(|_| ())
}

#[cfg(target_os = "macos")]
fn read() -> Result<Option<String>, String> {
    let out = run(std::process::Command::new("pbpaste"), None)?;
    Ok((!out.is_empty()).then_some(out))
}

#[cfg(target_os = "linux")]
const BY: &str = "the harness's GTK clipboard";

/// `f` on the harness's main thread, where GTK is; its answer within 10 s.
#[cfg(target_os = "linux")]
fn on_main<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    let app = crate::APP.get().ok_or("the harness is not up")?;
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(std::time::Duration::from_secs(10))
        .map_err(|_| "the harness's main thread did not answer".to_string())
}

/// The clipboard, on the main thread. Wayland gives it to the focused window alone, and the harness takes
/// no focus: where the harness is a Wayland client and there is an X11 display (XWayland: WSLg, where
/// Termpaper is an X11 client itself), the X11 display's clipboard.
#[cfg(target_os = "linux")]
fn board() -> gtk::Clipboard {
    use gtk::glib::prelude::ObjectExt;
    thread_local! {
        static X11: std::cell::OnceCell<Option<gtk::gdk::Display>> = const { std::cell::OnceCell::new() };
    }
    let wayland =
        gtk::gdk::Display::default().is_some_and(|d| d.type_().name().contains("Wayland"));
    let x11 = if wayland {
        X11.with(|x| {
            x.get_or_init(|| {
                std::env::var("DISPLAY")
                    .ok()
                    .filter(|d| !d.is_empty())
                    .and_then(|d| gtk::gdk::Display::open(&d))
            })
            .clone()
        })
    } else {
        None
    };
    match x11 {
        Some(d) => gtk::Clipboard::for_display(&d, &gtk::gdk::SELECTION_CLIPBOARD),
        None => gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD),
    }
}

#[cfg(target_os = "linux")]
fn write(text: &str) -> Result<(), String> {
    let text = text.to_string();
    on_main(move || board().set_text(&text))
}

#[cfg(target_os = "linux")]
fn read() -> Result<Option<String>, String> {
    on_main(|| board().wait_for_text().map(String::from))
}
