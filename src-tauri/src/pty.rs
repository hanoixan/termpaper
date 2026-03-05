use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize, Child};
use std::collections::HashMap;
use std::io::{BufRead, Read, Write, BufWriter};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use tauri::Emitter;

pub struct PtySession {
    pub writer: Box<dyn Write + Send>,
    pub master: Box<dyn MasterPty + Send>,
    pub child: Box<dyn Child + Send + Sync>,
    pub opted_in: bool,
    input_streams: Arc<Mutex<HashMap<String, BufWriter<TcpStream>>>>,
    pending_input: Arc<Mutex<HashMap<String, Vec<Vec<u8>>>>>,
}

impl PtySession {
    pub fn send_to_input_channel(&self, client_id: &str, data: &[u8]) -> Result<(), String> {
        let mut streams = self.input_streams.lock().unwrap();
        if let Some(writer) = streams.get_mut(client_id) {
            writer.write_all(data).map_err(|e| e.to_string())?;
            writer.flush().map_err(|e| e.to_string())?;
        } else {
            // Not connected yet — buffer for later
            let mut pending = self.pending_input.lock().unwrap();
            pending.entry(client_id.to_string()).or_default().push(data.to_vec());
        }
        Ok(())
    }
}

pub fn spawn_shell(
    shell: &str,
    rows: u16,
    cols: u16,
) -> Result<(PtySession, Box<dyn Read + Send>), Box<dyn std::error::Error>> {
    let pty_system = native_pty_system();
    let pair = pty_system.openpty(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    })?;

    // Bind TCP listener on localhost with OS-assigned port
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();

    let mut cmd = CommandBuilder::new(shell);
    cmd.env("TERMPAPER_INPUT_PORT", port.to_string());

    let child = pair.slave.spawn_command(cmd)?;
    drop(pair.slave);

    let reader = pair.master.try_clone_reader()?;
    let writer = pair.master.take_writer()?;

    let input_streams: Arc<Mutex<HashMap<String, BufWriter<TcpStream>>>> = Arc::new(Mutex::new(HashMap::new()));
    let pending_input: Arc<Mutex<HashMap<String, Vec<Vec<u8>>>>> = Arc::new(Mutex::new(HashMap::new()));

    // Spawn background thread to accept connections.  Each new connection
    // sends a handshake line with the client ID, which is used as the key
    // to support multiple simultaneous Python processes.
    {
        let input_streams = Arc::clone(&input_streams);
        let pending_input = Arc::clone(&pending_input);
        std::thread::spawn(move || {
            while let Ok((stream, _addr)) = listener.accept() {
                // Read the client ID handshake line
                let mut buf_reader = std::io::BufReader::new(&stream);
                let mut handshake = String::new();
                if buf_reader.read_line(&mut handshake).is_err() {
                    continue;
                }
                let client_id = handshake.trim_end_matches('\n').trim_end_matches('\r').to_string();
                if client_id.is_empty() {
                    continue;
                }

                // Reconstruct the TcpStream from the BufReader's inner ref
                // by cloning — we need the stream for writing
                let write_stream = match stream.try_clone() {
                    Ok(s) => s,
                    Err(_) => continue,
                };
                let mut writer = BufWriter::new(write_stream);

                // Flush any pending messages for this client
                {
                    let mut pending = pending_input.lock().unwrap();
                    if let Some(msgs) = pending.remove(&client_id) {
                        for msg in msgs {
                            let _ = writer.write_all(&msg);
                        }
                        let _ = writer.flush();
                    }
                }
                input_streams.lock().unwrap().insert(client_id, writer);
            }
        });
    }

    Ok((
        PtySession {
            writer,
            master: pair.master,
            child,
            opted_in: false,
            input_streams,
            pending_input,
        },
        reader,
    ))
}

/// Reads from `reader` in a loop, calling `on_data` for each chunk and `on_exit` when done.
/// This is the testable core of the read loop — no Tokio runtime required.
pub fn read_loop(
    mut reader: Box<dyn Read + Send>,
    on_data: impl Fn(&[u8]) + Send + 'static,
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
) {
    let sid = session_id.clone();
    let ah = app_handle.clone();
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
