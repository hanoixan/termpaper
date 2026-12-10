//! The system clipboard, set and read by the harness: a program apart from Termpaper, so a paste in
//! Termpaper reads another program's text, as the user's does (harness.clipboardSet, harness.clipboardGet,
//! harness.clipboardRestore). Windows: PowerShell's Set-Clipboard and Get-Clipboard, with no console window.
//! macOS: pbcopy and pbpaste. Linux: the harness's own GTK clipboard, on its main thread (no clipboard tool
//! need be installed), the X11 display's where there is one beside Wayland (`board`). The first set keeps the
//! clipboard's text, which harness.clipboardRestore puts back (text only; on Linux the harness owns it
//! then, so it lasts until the harness quits).

use serde_json::{json, Value};
use std::sync::Mutex;
#[cfg(any(not(target_os = "linux"), test))]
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
            #[cfg(target_os = "linux")]
            keep()?;
            Ok(json!({ "restored": true }))
        }
        _ => Ok(json!({ "restored": false })),
    }
}

/// Puts back the text the clipboard had before the first set, if a set saved one: the harness's finish,
/// however the run ended. None when nothing was saved.
pub fn restore_saved() -> Option<Result<Value, String>> {
    if saved().is_none() {
        return None;
    }
    Some(restore())
}

/// How long a clipboard tool may take.
#[cfg(any(not(target_os = "linux"), test))]
const TOOL_WAIT: Duration = Duration::from_secs(10);

/// Runs `command` with `input` on its standard input, and gives its standard output; stopped (it is the
/// harness's own) if it takes longer than TOOL_WAIT. Its input is written, and its output and errors read,
/// on threads of their own while it runs: a pipe holds a few KB on Windows, so a big clipboard would stop
/// the tool writing until it was read.
#[cfg(any(not(target_os = "linux"), test))]
fn run(mut command: std::process::Command, input: Option<&str>) -> Result<String, String> {
    use std::io::{Read, Write};
    use std::process::Stdio;
    // Every caller's command comes from spawn::helper, which already sets CREATE_NO_WINDOW.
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
    let writer = match (input, child.stdin.take()) {
        (Some(input), Some(mut stdin)) => {
            let input = input.as_bytes().to_vec();
            // Its end closes the pipe, so the tool sees the end of its input.
            Some(std::thread::spawn(move || stdin.write_all(&input)))
        }
        _ => None,
    };
    fn drain(pipe: Option<impl Read + Send + 'static>) -> std::thread::JoinHandle<Vec<u8>> {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(mut p) = pipe {
                let _ = p.read_to_end(&mut bytes);
            }
            bytes
        })
    }
    let out = drain(child.stdout.take());
    let err = drain(child.stderr.take());
    let until = Instant::now() + TOOL_WAIT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {}
            Err(e) => {
                // Not left running unwatched.
                let _ = child.kill();
                let _ = child.wait();
                return Err(e.to_string());
            }
        }
        if Instant::now() >= until {
            // Killed, its pipes close, and the threads end.
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "the clipboard tool took over {} s",
                TOOL_WAIT.as_secs()
            ));
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    if let Some(w) = writer {
        if let Ok(Err(e)) = w.join() {
            return Err(format!("the clipboard tool's input: {e}"));
        }
    }
    let out = String::from_utf8_lossy(&out.join().unwrap_or_default()).into_owned();
    let err = String::from_utf8_lossy(&err.join().unwrap_or_default()).into_owned();
    if !status.success() {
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
    let mut c = crate::spawn::helper("powershell.exe");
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

/// pbcopy or pbpaste, in UTF-8: they use the locale's encoding, and a harness started over SSH or by
/// launchd has none (é would come back as Ã©).
#[cfg(target_os = "macos")]
fn pb(name: &str) -> std::process::Command {
    let mut c = crate::spawn::helper(name);
    c.env("LANG", "en_US.UTF-8").env("LC_ALL", "en_US.UTF-8");
    c
}

#[cfg(target_os = "macos")]
fn write(text: &str) -> Result<(), String> {
    run(pb("pbcopy"), Some(text)).map(|_| ())
}

#[cfg(target_os = "macos")]
fn read() -> Result<Option<String>, String> {
    let out = run(pb("pbpaste"), None)?;
    Ok((!out.is_empty()).then_some(out))
}

#[cfg(target_os = "linux")]
const BY: &str = "the harness's GTK clipboard";

/// `f` on the harness's main thread, where GTK is; its answer within 10 s.
#[cfg(target_os = "linux")]
fn on_main<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    // Already there (the harness's exit, on the main thread): at once, or it would wait on itself.
    if gtk::glib::MainContext::default().is_owner() {
        return Ok(f());
    }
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

/// The restored text handed to the desktop's clipboard manager, where there is one, so it outlasts the
/// harness, which owns it (GTK's `store`). With none, it goes when the harness quits.
#[cfg(target_os = "linux")]
fn keep() -> Result<(), String> {
    on_main(|| {
        let board = board();
        // Every target the text has (gtk-rs has no binding for it).
        // SAFETY: on the GTK main thread, with a live clipboard; null targets means every target.
        unsafe {
            use gtk::glib::translate::ToGlibPtr;
            gtk::ffi::gtk_clipboard_set_can_store(board.to_glib_none().0, std::ptr::null(), 0);
        }
        board.store();
    })
}

#[cfg(target_os = "linux")]
fn read() -> Result<Option<String>, String> {
    on_main(|| board().wait_for_text().map(String::from))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A command that writes `bytes` bytes to its standard output.
    fn writes(bytes: usize) -> std::process::Command {
        #[cfg(windows)]
        {
            let mut c = crate::spawn::helper("powershell.exe");
            c.args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                &format!("[Console]::Out.Write('x' * {bytes})"),
            ]);
            c
        }
        #[cfg(not(windows))]
        {
            let mut c = crate::spawn::helper("sh");
            c.args(["-c", &format!("head -c {bytes} /dev/zero | tr '\\0' x")]);
            c
        }
    }

    /// A tool's output far past a pipe's buffer (a big clipboard) is read while it runs, not after: the
    /// tool never stops writing, and all of it comes back.
    #[test]
    fn a_big_output_is_read_whole_and_in_time() {
        let bytes = 8 << 20;
        let started = Instant::now();
        let out = run(writes(bytes), None).unwrap();
        assert_eq!(out.len(), bytes);
        assert!(out.bytes().all(|b| b == b'x'));
        assert!(started.elapsed() < TOOL_WAIT);
    }

    /// A big input reaches the tool whole while its output is read.
    #[test]
    fn a_big_input_goes_through() {
        let text = "y".repeat(8 << 20);
        #[cfg(windows)]
        let echo = {
            let mut c = crate::spawn::helper("powershell.exe");
            c.args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Console]::Out.Write([Console]::In.ReadToEnd().Length)",
            ]);
            c
        };
        #[cfg(not(windows))]
        let echo = {
            let mut c = crate::spawn::helper("sh");
            c.args(["-c", "wc -c | tr -d ' '"]);
            c
        };
        let out = run(echo, Some(&text)).unwrap();
        assert_eq!(out.trim(), (8 << 20).to_string());
    }

    /// The system clipboard set to a big text and read back (the owner's clipboard: only when asked,
    /// TERMPAPER_TEST_CLIPBOARD=1; its text is put back). Not on Linux, where it is the harness's GTK one.
    #[cfg(not(target_os = "linux"))]
    #[test]
    fn a_big_clipboard_round_trips() {
        if std::env::var_os("TERMPAPER_TEST_CLIPBOARD").is_none_or(|v| v != "1") {
            eprintln!("SKIPPED: TERMPAPER_TEST_CLIPBOARD=1 runs it (it uses the system clipboard)");
            return;
        }
        let text = format!("{}\u{e9}\u{4e2d}", "z".repeat(4 << 20));
        set(&text).unwrap();
        let back = get().unwrap();
        restore_saved();
        assert_eq!(back["text"].as_str(), Some(text.as_str()));
    }
}
