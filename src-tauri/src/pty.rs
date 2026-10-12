use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize, Child};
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

pub fn spawn_shell(
    shell: &str,
    rows: u16,
    cols: u16,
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
