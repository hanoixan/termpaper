use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize, Child};
use base64::Engine;
use std::collections::HashMap;
use std::io::{BufRead, Read, Write, BufWriter};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use tauri::Emitter;

use crate::echo_strip::EchoStripper;

pub struct PtySession {
    pub writer: Box<dyn Write + Send>,
    pub master: Box<dyn MasterPty + Send>,
    pub child: Box<dyn Child + Send + Sync>,
    pub opted_in: bool,
    pub use_tcp: bool,
    /// PTY output reader, held until the frontend has registered the session
    /// and calls `start_session_output`; anything emitted earlier would be dropped.
    pub pending_reader: Option<Box<dyn Read + Send>>,
    /// Opaque frontend description of the pane (id, shell, start folder,
    /// command), kept so a window that adopts this session can recover it.
    pub meta: Option<String>,
    input_streams: Arc<Mutex<HashMap<String, BufWriter<TcpStream>>>>,
    pending_input: Arc<Mutex<HashMap<String, Vec<Vec<u8>>>>>,
}

impl PtySession {
    pub fn send_to_input_channel(&mut self, client_id: &str, data: &[u8]) -> Result<(), String> {
        if self.use_tcp {
            let mut streams = self.input_streams.lock().unwrap();
            if let Some(writer) = streams.get_mut(client_id) {
                writer.write_all(data).map_err(|e| e.to_string())?;
                writer.flush().map_err(|e| e.to_string())?;
            } else {
                // Not connected yet — buffer for later
                let mut pending = self.pending_input.lock().unwrap();
                pending.entry(client_id.to_string()).or_default().push(data.to_vec());
            }
        } else {
            // 1338 mode: write directly to PTY stdin
            self.writer.write_all(data).map_err(|e| e.to_string())?;
            self.writer.flush().map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

/// PowerShell prompt wrapper that prefixes each prompt with OSC 9;9 and the
/// current filesystem path. It runs after the profile, so it wraps whatever
/// prompt the profile set, and does nothing if the profile already did this.
const POWERSHELL_CWD_REPORT: &str = r#"if (-not $global:__termpaperPrompt) {
  $global:__termpaperPrompt = $function:prompt
  function global:prompt {
    $loc = $executionContext.SessionState.Path.CurrentLocation
    $osc = if ($loc.Provider.Name -eq 'FileSystem') { "$([char]27)]9;9;`"$($loc.ProviderPath)`"$([char]27)\" } else { '' }
    $osc + (& $global:__termpaperPrompt)
  }
}"#;

/// Arguments and environment variables that make cmd and PowerShell report
/// their working directory (OSC 9;9) at every prompt, which neither does by
/// default. `prompt_env` is the inherited `PROMPT` variable. Other shells get
/// nothing; they are expected to send OSC 7 themselves.
pub fn cwd_report_setup(shell: &str, prompt_env: Option<&str>) -> (Vec<String>, Vec<(String, String)>) {
    let stem = std::path::Path::new(shell)
        .file_stem()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match stem.as_str() {
        "cmd" => {
            let base = prompt_env.unwrap_or("$P$G");
            if base.contains("]9;9;") {
                return (Vec::new(), Vec::new());
            }
            (Vec::new(), vec![("PROMPT".to_string(), format!("$E]9;9;$P$E\\{base}"))])
        }
        "powershell" | "pwsh" => {
            let utf16: Vec<u8> = POWERSHELL_CWD_REPORT
                .encode_utf16()
                .flat_map(|unit| unit.to_le_bytes())
                .collect();
            let encoded = base64::engine::general_purpose::STANDARD.encode(utf16);
            (vec!["-NoExit".to_string(), "-EncodedCommand".to_string(), encoded], Vec::new())
        }
        _ => (Vec::new(), Vec::new()),
    }
}

pub fn spawn_shell(
    shell: &str,
    rows: u16,
    cols: u16,
    cwd: Option<&str>,
    extra_env: &[(String, String)],
) -> Result<(PtySession, Box<dyn Read + Send>, bool), Box<dyn std::error::Error>> {
    let use_tcp = std::env::var("TERMPAPER_USE_TCP").is_ok();

    let pty_system = native_pty_system();
    let pair = pty_system.openpty(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    })?;

    let input_streams: Arc<Mutex<HashMap<String, BufWriter<TcpStream>>>> = Arc::new(Mutex::new(HashMap::new()));
    let pending_input: Arc<Mutex<HashMap<String, Vec<Vec<u8>>>>> = Arc::new(Mutex::new(HashMap::new()));

    let mut cmd = CommandBuilder::new(shell);
    let (args, env) = cwd_report_setup(shell, std::env::var("PROMPT").ok().as_deref());
    cmd.args(&args);
    for (key, value) in env.iter().chain(extra_env) {
        cmd.env(key, value);
    }
    // A folder that no longer exists falls back to the default rather than failing the spawn.
    if let Some(dir) = cwd.filter(|d| std::path::Path::new(d).is_dir()) {
        cmd.cwd(dir);
    }

    if use_tcp {
        // Legacy TCP mode: bind listener, set env var
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let port = listener.local_addr()?.port();
        cmd.env("TERMPAPER_INPUT_PORT", port.to_string());

        // Spawn background thread to accept TCP connections
        let streams_clone = Arc::clone(&input_streams);
        let pending_clone = Arc::clone(&pending_input);
        std::thread::spawn(move || {
            while let Ok((stream, _addr)) = listener.accept() {
                let mut buf_reader = std::io::BufReader::new(&stream);
                let mut handshake = String::new();
                if buf_reader.read_line(&mut handshake).is_err() {
                    continue;
                }
                let client_id = handshake.trim_end_matches('\n').trim_end_matches('\r').to_string();
                if client_id.is_empty() {
                    continue;
                }

                let write_stream = match stream.try_clone() {
                    Ok(s) => s,
                    Err(_) => continue,
                };
                let mut writer = BufWriter::new(write_stream);

                // Flush any pending messages for this client
                {
                    let mut pending = pending_clone.lock().unwrap();
                    if let Some(msgs) = pending.remove(&client_id) {
                        for msg in msgs {
                            let _ = writer.write_all(&msg);
                        }
                        let _ = writer.flush();
                    }
                }
                streams_clone.lock().unwrap().insert(client_id, writer);
            }
        });
    }
    // In 1338 mode: no TCP listener, no TERMPAPER_INPUT_PORT env var

    // Children inherit our "ignore Ctrl+C" flag. If whatever launched us set it,
    // ConPTY's Ctrl+C would never interrupt programs run from the shell, so clear it.
    #[cfg(windows)]
    {
        extern "system" {
            fn SetConsoleCtrlHandler(handler: usize, add: i32) -> i32;
        }
        unsafe {
            SetConsoleCtrlHandler(0, 0);
        }
    }

    let child = pair.slave.spawn_command(cmd)?;
    drop(pair.slave);

    let reader = pair.master.try_clone_reader()?;
    let writer = pair.master.take_writer()?;

    Ok((
        PtySession {
            writer,
            master: pair.master,
            child,
            opted_in: false,
            use_tcp,
            pending_reader: None,
            meta: None,
            input_streams,
            pending_input,
        },
        reader,
        use_tcp,
    ))
}

/// Reads from `reader` in a loop, calling `on_data` for each chunk and `on_exit` when done.
/// This is the testable core of the read loop — no Tokio runtime required.
pub fn read_loop(
    mut reader: Box<dyn Read + Send>,
    mut on_data: impl FnMut(&[u8]) + Send + 'static,
    on_exit: impl FnOnce() + Send + 'static,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => on_data(&buf[..n]),
                Err(_) => break,
            }
        }
        on_exit();
    })
}

pub fn start_read_loop(
    app_handle: tauri::AppHandle,
    session_id: String,
    reader: Box<dyn Read + Send>,
    use_tcp: bool,
) {
    let sid = session_id.clone();
    let ah = app_handle.clone();

    if use_tcp {
        // TCP mode: no echo stripping needed
        read_loop(
            reader,
            move |data| {
                let _ = ah.emit(
                    "pty-output",
                    serde_json::json!({
                        "session_id": sid,
                        "data": data,
                    }),
                );
            },
            move || {
                let _ = app_handle.emit(
                    "pty-exit",
                    serde_json::json!({
                        "session_id": session_id,
                    }),
                );
            },
        );
    } else {
        // 1338 mode: strip echoed SOH frames from output
        let mut stripper = EchoStripper::new();
        read_loop(
            reader,
            move |data| {
                let clean = stripper.process(data);
                if !clean.is_empty() {
                    let _ = ah.emit(
                        "pty-output",
                        serde_json::json!({
                            "session_id": sid,
                            "data": clean,
                        }),
                    );
                }
            },
            move || {
                let _ = app_handle.emit(
                    "pty-exit",
                    serde_json::json!({
                        "session_id": session_id,
                    }),
                );
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[test]
    fn cmd_prompt_gets_cwd_report_prefix() {
        let (args, env) = cwd_report_setup("C:\\Windows\\System32\\CMD.EXE", None);
        assert!(args.is_empty());
        assert_eq!(env, vec![("PROMPT".to_string(), "$E]9;9;$P$E\\$P$G".to_string())]);
    }

    #[test]
    fn cmd_keeps_an_inherited_prompt() {
        let (_, env) = cwd_report_setup("cmd.exe", Some("[$T] $P$G"));
        assert_eq!(env[0].1, "$E]9;9;$P$E\\[$T] $P$G");
        let (_, env) = cwd_report_setup("cmd.exe", Some(&env[0].1.clone()));
        assert!(env.is_empty(), "already reporting, so left alone");
    }

    #[test]
    fn powershell_gets_an_encoded_prompt_wrapper() {
        for shell in ["powershell.exe", "C:\\Program Files\\PowerShell\\7\\pwsh.exe"] {
            let (args, env) = cwd_report_setup(shell, None);
            assert!(env.is_empty());
            assert_eq!(&args[..2], &["-NoExit", "-EncodedCommand"]);
            let bytes = base64::engine::general_purpose::STANDARD.decode(&args[2]).unwrap();
            let units: Vec<u16> = bytes.chunks(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            assert_eq!(String::from_utf16(&units).unwrap(), POWERSHELL_CWD_REPORT);
        }
    }

    #[test]
    fn other_shells_are_left_alone() {
        assert_eq!(cwd_report_setup("bash.exe", None), (Vec::new(), Vec::new()));
        assert_eq!(cwd_report_setup("/bin/zsh", Some("$P$G")), (Vec::new(), Vec::new()));
    }

    #[test]
    fn read_loop_works_without_tokio_runtime() {
        // This test verifies that the read loop runs on a plain std::thread.
        // The original bug used tokio::task::spawn_blocking, which panics
        // outside a Tokio runtime — exactly the context Tauri commands run in.
        let data = b"hello from pty";
        let reader: Box<dyn Read + Send> = Box::new(std::io::Cursor::new(data.to_vec()));

        let received = Arc::new(Mutex::new(Vec::new()));
        let received_clone = received.clone();
        let exited = Arc::new(Mutex::new(false));
        let exited_clone = exited.clone();

        let handle = read_loop(
            reader,
            move |chunk| {
                received_clone.lock().unwrap().extend_from_slice(chunk);
            },
            move || {
                *exited_clone.lock().unwrap() = true;
            },
        );

        handle.join().expect("read loop thread panicked");

        assert_eq!(&*received.lock().unwrap(), data);
        assert!(*exited.lock().unwrap());
    }
}

/// End-to-end: each Windows shell started through `spawn_shell` reports its
/// working directory with OSC 9;9 after a `cd`, with no profile changes.
#[cfg(all(test, windows))]
mod cwd_report_tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    fn reports_cwd_after_cd(shell: &str, cd: &str) {
        let (mut session, mut reader, _) = spawn_shell(shell, 24, 80, None, &[]).expect("spawn");
        let out = Arc::new(Mutex::new(Vec::<u8>::new()));
        let out_reader = out.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 { break; }
                out_reader.lock().unwrap().extend_from_slice(&buf[..n]);
            }
        });

        let want = "\x1b]9;9;";
        let deadline = Instant::now() + Duration::from_secs(20);
        let mut answered_dsr = false;
        let mut sent_cd = false;
        let mut found = false;
        while Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
            let text = String::from_utf8_lossy(&out.lock().unwrap()).to_string();
            if !answered_dsr && text.contains("\x1b[6n") {
                session.writer.write_all(b"\x1b[1;1R").unwrap();
                session.writer.flush().unwrap();
                answered_dsr = true;
            }
            if !sent_cd && Instant::now() + Duration::from_secs(14) < deadline {
                continue;
            }
            if !sent_cd {
                session.writer.write_all(cd.as_bytes()).unwrap();
                session.writer.flush().unwrap();
                sent_cd = true;
            }
            if text.split(want).skip(1).any(|rest| rest.trim_start_matches('"').to_lowercase().starts_with("c:\\windows")) {
                found = true;
                break;
            }
        }
        let _ = session.child.kill();
        let text = String::from_utf8_lossy(&out.lock().unwrap()).to_string();
        assert!(found, "{shell}: no OSC 9;9 for C:\\Windows in output: {text:?}");
    }

    #[test]
    fn cmd_reports_cwd() {
        reports_cwd_after_cd("cmd.exe", "cd /d C:\\Windows\r");
    }

    #[test]
    fn powershell_reports_cwd() {
        reports_cwd_after_cd("powershell.exe", "Set-Location C:\\Windows\r");
    }
}
