//! Dev harness only: every pane's pty traffic, as it passes, into one file a session
//! (`TERMPAPER_PTY_CAPTURE=<folder>`; nothing without it, and nothing in any other build). A line of JSON
//! each: `t` (ms since the first), `k` (`o` the pty's output as read, `i` input as written, `r` a resize
//! as applied, with `rows` and `cols`) and `b`, the bytes in Base64. For item 6 of the soak (the Windows
//! stale characters after a full-screen program ends, panes refitted under it): what ConPTY sent, in
//! order with the resizes and the keys.
//! A file stops at CAP_BYTES.

#[cfg(feature = "dev-harness")]
mod on {
    use base64::Engine as _;
    use std::collections::HashMap;
    use std::io::Write as _;
    use std::path::PathBuf;
    use std::sync::{Mutex, OnceLock};
    use std::time::Instant;

    /// The most one session's file takes.
    const CAP_BYTES: u64 = 512 * 1024 * 1024;

    struct Capture {
        dir: PathBuf,
        start: Instant,
        files: Mutex<HashMap<String, (std::fs::File, u64)>>,
    }

    fn capture() -> Option<&'static Capture> {
        static CAPTURE: OnceLock<Option<Capture>> = OnceLock::new();
        CAPTURE
            .get_or_init(|| {
                let dir = PathBuf::from(std::env::var_os("TERMPAPER_PTY_CAPTURE")?);
                std::fs::create_dir_all(&dir).ok()?;
                crate::applog::info(&format!("pty capture: into {}", dir.display()));
                Some(Capture {
                    dir,
                    start: Instant::now(),
                    files: Mutex::new(HashMap::new()),
                })
            })
            .as_ref()
    }

    pub fn end(session: &str) {
        let Some(c) = capture() else { return };
        c.files
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(session);
    }

    pub fn record(session: &str, kind: &str, data: &[u8], size: Option<(u16, u16)>) {
        let Some(c) = capture() else { return };
        // A session id is a UUID: a file name as it is; anything else is left out.
        if session.is_empty()
            || !session
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
        {
            return;
        }
        let mut line = serde_json::json!({
            "t": c.start.elapsed().as_secs_f64() * 1000.0,
            "k": kind,
            "b": base64::engine::general_purpose::STANDARD.encode(data),
        });
        if let Some((rows, cols)) = size {
            line["rows"] = rows.into();
            line["cols"] = cols.into();
        }
        let mut files = c.files.lock().unwrap_or_else(|p| p.into_inner());
        if !files.contains_key(session) {
            let Ok(file) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(c.dir.join(format!("{session}.jsonl")))
            else {
                return;
            };
            // Appended to: what a file already holds counts against its cap.
            let held = file.metadata().map_or(0, |m| m.len());
            files.insert(session.to_string(), (file, held));
        }
        if let Some((file, written)) = files.get_mut(session) {
            let text = format!("{line}\n");
            if *written + text.len() as u64 <= CAP_BYTES && file.write_all(text.as_bytes()).is_ok()
            {
                *written += text.len() as u64;
            }
        }
    }
}

/// The session ended: its file closed (were every file kept open, a soak's thousands of panes would run
/// out of handles).
pub fn end(session: &str) {
    #[cfg(feature = "dev-harness")]
    on::end(session);
    #[cfg(not(feature = "dev-harness"))]
    let _ = session;
}

/// The pty's output, as read.
pub fn output(session: &str, data: &[u8]) {
    #[cfg(feature = "dev-harness")]
    on::record(session, "o", data, None);
    #[cfg(not(feature = "dev-harness"))]
    let _ = (session, data);
}

/// Input, as written to the pty.
pub fn input(session: &str, data: &[u8]) {
    #[cfg(feature = "dev-harness")]
    on::record(session, "i", data, None);
    #[cfg(not(feature = "dev-harness"))]
    let _ = (session, data);
}

/// A resize, as applied to the pty.
pub fn resize(session: &str, rows: u16, cols: u16) {
    #[cfg(feature = "dev-harness")]
    on::record(session, "r", &[], Some((rows, cols)));
    #[cfg(not(feature = "dev-harness"))]
    let _ = (session, rows, cols);
}
