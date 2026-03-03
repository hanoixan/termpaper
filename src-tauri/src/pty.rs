use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize, Child};
use std::io::{Read, Write};
use tauri::Emitter;

pub struct PtySession {
    pub writer: Box<dyn Write + Send>,
    pub master: Box<dyn MasterPty + Send>,
    pub child: Box<dyn Child + Send + Sync>,
    pub opted_in: bool,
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

    let cmd = CommandBuilder::new(shell);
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
