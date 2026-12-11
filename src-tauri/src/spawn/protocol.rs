//! What `termpaper -w`/`-W` (the caller) and the running app say over their channel: one JSON
//! object per line. The caller sends a `ToApp::Spawn`, and hears `Accepted` (or `Refused`); then,
//! when the pane ends, `Exit` with its status. While it waits it may send `Interrupt` (its Ctrl+C).
//! A plain launch while the app runs sends a `ToApp::Launch` instead, and hears `Launched`.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Read, Write};

/// The protocol's version: a request of another is refused, saying so.
pub const VERSION: u32 = 1;

/// The longest line either side reads (a request carries the caller's whole environment).
pub const MAX_LINE: usize = 4 << 20;

/// What the caller asks for: a window with a pane that runs `command` as `shell` would at its
/// prompt, in `cwd`, with `env`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Default)]
pub struct Request {
    /// The caller's folder.
    pub cwd: String,
    /// The caller's environment, all of it, in its order.
    pub env: Vec<(String, String)>,
    /// The caller's shell (its parent process, when a shell), or None: the pane's default.
    pub shell: Option<String>,
    /// The command, word for word as the caller was given it; empty for the shell alone.
    pub command: Vec<String>,
    /// The Termpaper window the caller runs in (`TERMPAPER_WINDOW`), whose size the new one takes.
    pub window: Option<String>,
    /// `-w` (true) or `-W`: both hear the exit, only a `-w` caller sends interrupts.
    pub wait: bool,
    /// What the pane is to say before its command (the caller's folder was gone, say).
    #[serde(default)]
    pub note: Option<String>,
    /// The tab's title, as a terminal launcher gives it (`--title`, xdg-terminal-exec's
    /// `X-TerminalArgTitle`); None: the command's.
    #[serde(default)]
    pub title: Option<String>,
    /// The pane stays open when its command ends, whatever its status (`--hold`,
    /// `X-TerminalArgHold`); otherwise it closes on status 0.
    #[serde(default)]
    pub hold: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ToApp {
    Spawn {
        version: u32,
        request: Request,
    },
    /// The caller's Ctrl+C: the pane gets one too.
    Interrupt,
    /// A plain launch (`termpaper`, `termpaper --shell X`) while the app runs: its arguments (the
    /// program first) and folder, for the app to do what a second launch asks.
    Launch {
        version: u32,
        args: Vec<String>,
        cwd: String,
        /// The terminal's launch that started this one (`detach`), which waits for it: the app
        /// says it is up (`Ready`) once it has taken this launch.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        launch_id: Option<String>,
    },
    /// A terminal's launch that started an app (`detach`), for its launch `id`: answered `Ready`
    /// once that launch is up (the app's first window open, if it is that launch's app; else the
    /// app took it, handed over).
    Ready {
        version: u32,
        id: String,
    },
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ToCaller {
    /// The window (by label) is opening.
    Accepted {
        window: String,
    },
    Refused {
        reason: String,
    },
    /// The pane's process ended, with this status (None if unknown).
    Exit {
        code: Option<i64>,
    },
    /// The pane's process could not start.
    Failed {
        reason: String,
    },
    /// The app has taken a `Launch`.
    Launched,
    /// The app is up (`ToApp::Ready`).
    Ready,
}

/// Writes `message` as one line, and flushes it.
pub fn write_message<W: Write + ?Sized, T: Serialize>(out: &mut W, message: &T) -> io::Result<()> {
    let mut line = serde_json::to_vec(message)?;
    line.push(b'\n');
    out.write_all(&line)?;
    out.flush()
}

/// Reads one line's message; None at the end of the stream. A line longer than `MAX_LINE`, or one
/// that is not such a message, is an error (`InvalidData`).
pub fn read_message<R: BufRead, T: DeserializeOwned>(input: &mut R) -> io::Result<Option<T>> {
    let mut line = Vec::new();
    let read = input
        .by_ref()
        .take(MAX_LINE as u64 + 1)
        .read_until(b'\n', &mut line)?;
    if read == 0 {
        return Ok(None);
    }
    if line.last() != Some(&b'\n') {
        let why = if line.len() > MAX_LINE {
            "a message longer than the limit"
        } else {
            "a message cut short"
        };
        return Err(io::Error::new(io::ErrorKind::InvalidData, why));
    }
    serde_json::from_slice(&line)
        .map(Some)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

/// Why a request cannot be run, if it cannot: a string with a NUL (no process takes one), an
/// environment variable with no name or an `=` in it, or a folder that is not absolute.
pub fn invalid(request: &Request) -> Option<String> {
    let strings = std::iter::once(&request.cwd)
        .chain(request.shell.iter())
        .chain(request.command.iter())
        .chain(request.window.iter())
        .chain(request.title.iter())
        .chain(request.env.iter().flat_map(|(k, v)| [k, v]));
    if strings.into_iter().any(|s| s.contains('\0')) {
        return Some("a NUL in the request".into());
    }
    // Windows keeps per-drive folders in variables named "=C:" and so on.
    let bad_name = |k: &str| {
        k.is_empty()
            || k.chars().skip(1).any(|c| c == '=')
            || (k.starts_with('=') && !cfg!(windows))
    };
    if let Some((k, _)) = request.env.iter().find(|(k, _)| bad_name(k)) {
        return Some(format!("an environment variable named {k:?}"));
    }
    if !std::path::Path::new(&request.cwd).is_absolute() {
        return Some(format!("the folder {:?} is not absolute", request.cwd));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> Request {
        Request {
            cwd: if cfg!(windows) {
                r"C:\work".into()
            } else {
                "/work".into()
            },
            env: vec![
                ("PATH".into(), "/bin".into()),
                ("EMPTY".into(), String::new()),
            ],
            shell: Some("/bin/bash".into()),
            command: vec!["ls".into(), "-la".into(), "a b".into()],
            window: Some("main".into()),
            wait: true,
            note: Some("a note".into()),
            title: None,
            hold: false,
        }
    }

    #[test]
    fn messages_go_one_per_line_and_come_back_the_same() {
        let mut wire = Vec::new();
        let spawn = ToApp::Spawn {
            version: VERSION,
            request: request(),
        };
        write_message(&mut wire, &spawn).unwrap();
        write_message(&mut wire, &ToApp::Interrupt).unwrap();
        assert_eq!(wire.iter().filter(|&&b| b == b'\n').count(), 2);
        let mut input = io::Cursor::new(wire);
        assert_eq!(read_message::<_, ToApp>(&mut input).unwrap(), Some(spawn));
        assert_eq!(
            read_message::<_, ToApp>(&mut input).unwrap(),
            Some(ToApp::Interrupt)
        );
        assert_eq!(read_message::<_, ToApp>(&mut input).unwrap(), None);
    }

    #[test]
    fn the_callers_messages_read_back() {
        let mut wire = Vec::new();
        for m in [
            ToCaller::Accepted { window: "w".into() },
            ToCaller::Exit { code: Some(130) },
            ToCaller::Exit { code: None },
            ToCaller::Failed {
                reason: "no shell".into(),
            },
            ToCaller::Refused {
                reason: "no".into(),
            },
        ] {
            wire.clear();
            write_message(&mut wire, &m).unwrap();
            assert_eq!(
                read_message::<_, ToCaller>(&mut io::Cursor::new(&wire)).unwrap(),
                Some(m)
            );
        }
    }

    #[test]
    fn the_wire_format_is_plain_json() {
        let mut wire = Vec::new();
        write_message(&mut wire, &ToCaller::Exit { code: Some(3) }).unwrap();
        assert_eq!(wire, b"{\"exit\":{\"code\":3}}\n");
        wire.clear();
        write_message(&mut wire, &ToApp::Interrupt).unwrap();
        assert_eq!(wire, b"\"interrupt\"\n");
    }

    #[test]
    fn a_plain_launch_goes_with_its_arguments_and_folder() {
        let launch = ToApp::Launch {
            version: VERSION,
            args: vec!["termpaper".into(), "--shell".into(), "zsh".into()],
            cwd: "/work".into(),
            launch_id: None,
        };
        let mut wire = Vec::new();
        write_message(&mut wire, &launch).unwrap();
        assert_eq!(
            wire,
            b"{\"launch\":{\"version\":1,\"args\":[\"termpaper\",\"--shell\",\"zsh\"],\"cwd\":\"/work\"}}
"
        );
        assert_eq!(
            read_message::<_, ToApp>(&mut io::Cursor::new(&wire)).unwrap(),
            Some(launch)
        );
        wire.clear();
        write_message(&mut wire, &ToCaller::Launched).unwrap();
        assert_eq!(
            wire,
            b"\"launched\"
"
        );
    }

    #[test]
    fn a_ready_probe_and_its_answer_are_plain_json() {
        let mut wire = Vec::new();
        write_message(
            &mut wire,
            &ToApp::Ready {
                version: VERSION,
                id: "l1".into(),
            },
        )
        .unwrap();
        assert_eq!(wire, b"{\"ready\":{\"version\":1,\"id\":\"l1\"}}\n");
        wire.clear();
        let marked = ToApp::Launch {
            version: VERSION,
            args: vec!["termpaper".into()],
            cwd: "/".into(),
            launch_id: Some("l1".into()),
        };
        write_message(&mut wire, &marked).unwrap();
        assert!(wire.ends_with(b",\"launch_id\":\"l1\"}}\n"));
        assert_eq!(
            read_message::<_, ToApp>(&mut io::Cursor::new(&wire)).unwrap(),
            Some(marked)
        );
        wire.clear();
        write_message(&mut wire, &ToCaller::Ready).unwrap();
        assert_eq!(wire, b"\"ready\"\n");
    }

    #[test]
    fn a_line_past_the_limit_is_refused_without_reading_it_all() {
        let mut wire = vec![b' '; MAX_LINE + 10];
        wire.push(b'\n');
        let mut input = io::Cursor::new(wire);
        let e = read_message::<_, ToApp>(&mut input).unwrap_err();
        assert_eq!(e.kind(), io::ErrorKind::InvalidData);
        assert!(input.position() <= MAX_LINE as u64 + 1);
    }

    #[test]
    fn a_cut_or_strange_line_is_an_error() {
        let e =
            read_message::<_, ToApp>(&mut io::Cursor::new(b"\"interrupt\"".to_vec())).unwrap_err();
        assert_eq!(e.kind(), io::ErrorKind::InvalidData);
        let e =
            read_message::<_, ToApp>(&mut io::Cursor::new(b"{\"run\":1}\n".to_vec())).unwrap_err();
        assert_eq!(e.kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn a_runnable_request_is_valid() {
        assert_eq!(invalid(&request()), None);
    }

    #[test]
    fn nuls_bad_names_and_relative_folders_are_not() {
        let mut r = request();
        r.command.push("a\0b".into());
        assert!(invalid(&r).is_some());
        let mut r = request();
        r.env.push(("A=B".into(), "c".into()));
        assert!(invalid(&r).is_some());
        let mut r = request();
        r.env.push((String::new(), "c".into()));
        assert!(invalid(&r).is_some());
        let mut r = request();
        r.cwd = "relative".into();
        assert!(invalid(&r).is_some());
    }
}
