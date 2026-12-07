//! macOS: what the system opens with Termpaper (declared in `macos/Info.plist`), each run in a
//! window of its own, as Terminal.app runs them:
//!
//! - a shell script (`.command`, `.tool`, `.sh`, ...): run in the home folder, by its path when it
//!   is executable, else by `/bin/sh`;
//! - `x-man-page://[section/]page`: `man [section] page`;
//! - `ssh://[user@]host[:port]`: `ssh [-p port] -- [user@]host`.
//!
//! What each becomes is worked out here on every platform (the tests run everywhere); only the
//! handler (`open`) is macOS's.

use tauri::Url;

/// What a URL the system opened with Termpaper runs, and where; or why it runs nothing.
#[derive(Debug, PartialEq, Eq)]
pub struct Run {
    pub command: Vec<String>,
    /// The folder it runs in: None for the home folder.
    pub cwd: Option<String>,
}

/// A word that cannot be taken for an option, and is plain: letters, digits and `._+:@-`, not
/// starting with `-` (`ssh://-oProxyCommand=...` must not become an option).
fn plain(word: &str) -> bool {
    !word.is_empty()
        && !word.starts_with('-')
        && word
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._+:@-".contains(c))
}

/// What `url` runs; `executable` says whether a file is (asked only for a `file:` URL).
pub fn run_for(url: &Url, executable: impl Fn(&std::path::Path) -> bool) -> Result<Run, String> {
    match url.scheme() {
        "file" => {
            let path = url
                .to_file_path()
                .map_err(|_| format!("not a local file: {url}"))?;
            let text = path
                .to_str()
                .ok_or_else(|| format!("a path that is not UTF-8: {}", path.display()))?
                .to_string();
            let command = if executable(&path) {
                vec![text]
            } else {
                vec!["/bin/sh".to_string(), text]
            };
            Ok(Run { command, cwd: None })
        }
        "x-man-page" => {
            let mut words: Vec<String> = url
                .host_str()
                .into_iter()
                .chain(url.path().split('/'))
                .filter(|w| !w.is_empty())
                .map(|w| percent_decode(w).ok_or_else(|| format!("not a manual page: {url}")))
                .collect::<Result<_, _>>()?;
            if words.is_empty() || words.len() > 2 || !words.iter().all(|w| plain(w)) {
                return Err(format!("not a manual page: {url}"));
            }
            words.insert(0, "man".to_string());
            Ok(Run {
                command: words,
                cwd: None,
            })
        }
        "ssh" => {
            // An IPv6 address without its brackets, as ssh takes it.
            let host = url
                .host_str()
                .map(|h| h.trim_start_matches('[').trim_end_matches(']'))
                .filter(|h| plain(h))
                .ok_or_else(|| format!("no host to reach: {url}"))?;
            let user =
                percent_decode(url.username()).ok_or_else(|| format!("not a user name: {url}"))?;
            let destination = if user.is_empty() {
                host.to_string()
            } else if plain(&user) {
                format!("{user}@{host}")
            } else {
                return Err(format!("not a user name: {url}"));
            };
            let mut command = vec!["ssh".to_string()];
            if let Some(port) = url.port() {
                command.extend(["-p".to_string(), port.to_string()]);
            }
            command.extend(["--".to_string(), destination]);
            Ok(Run { command, cwd: None })
        }
        other => Err(format!("Termpaper does not open {other}: URLs")),
    }
}

/// `%XX` decoded; None where that is not UTF-8.
fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let hex = |b: u8| (b as char).to_digit(16);
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).ok()
}

/// Opens a window for each of `urls` (macOS's "open" of the running app).
#[cfg(target_os = "macos")]
pub fn open(app: &tauri::AppHandle, urls: &[Url]) {
    use std::os::unix::fs::PermissionsExt;
    let executable = |p: &std::path::Path| {
        std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    };
    for url in urls {
        let run = match run_for(url, executable) {
            Ok(run) => run,
            Err(why) => {
                crate::applog::error(&format!("open: {why}"));
                continue;
            }
        };
        let cwd = run.cwd.unwrap_or_else(|| {
            crate::spawn::start::home()
                .and_then(|h| h.to_str().map(str::to_string))
                .unwrap_or_else(|| "/".to_string())
        });
        crate::applog::info(&format!("open: {} in a window", url.scheme()));
        if let Err(e) = crate::spawn::app::open_command(app, run.command, cwd) {
            crate::applog::error(&format!("open: {url}: {e}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(url: &str, executable: bool) -> Result<Run, String> {
        run_for(&Url::parse(url).unwrap(), |_| executable)
    }

    fn words(w: &[&str]) -> Vec<String> {
        w.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    #[cfg(unix)]
    fn a_script_runs_by_its_path_or_by_sh() {
        let r = run("file:///Users/me/My%20Tools/build.command", true).unwrap();
        assert_eq!(r.command, words(&["/Users/me/My Tools/build.command"]));
        assert_eq!(r.cwd, None, "the home folder, as Terminal.app");
        let r = run("file:///tmp/setup.sh", false).unwrap();
        assert_eq!(r.command, words(&["/bin/sh", "/tmp/setup.sh"]));
    }

    #[test]
    fn a_manual_page_url_runs_man() {
        assert_eq!(
            run("x-man-page://ls", false).unwrap().command,
            words(&["man", "ls"])
        );
        assert_eq!(
            run("x-man-page://3/printf", false).unwrap().command,
            words(&["man", "3", "printf"])
        );
        assert_eq!(
            run("x-man-page:///git-commit", false).unwrap().command,
            words(&["man", "git-commit"])
        );
        for bad in [
            "x-man-page://",
            "x-man-page://-P%20rm",
            "x-man-page://1/2/3",
            "x-man-page://ls%3Brm",
        ] {
            assert!(run(bad, false).is_err(), "{bad}");
        }
    }

    #[test]
    fn an_ssh_url_runs_ssh_and_never_takes_the_host_for_an_option() {
        assert_eq!(
            run("ssh://example.com", false).unwrap().command,
            words(&["ssh", "--", "example.com"])
        );
        assert_eq!(
            run("ssh://me@example.com:2222", false).unwrap().command,
            words(&["ssh", "-p", "2222", "--", "me@example.com"])
        );
        assert_eq!(
            run("ssh://me@[::1]", false).unwrap().command,
            words(&["ssh", "--", "me@::1"])
        );
        for bad in [
            "ssh://-oProxyCommand=evil",
            "ssh://-oProxyCommand=evil@host",
            "ssh://a%20b@host",
            "ssh:///nohost",
        ] {
            assert!(run(bad, false).is_err(), "{bad}");
        }
    }

    #[test]
    fn other_urls_run_nothing() {
        assert!(run("https://example.com", false).is_err());
        assert!(run("telnet://example.com", false).is_err());
    }

    /// The bundle declares what `run_for` takes, and no more.
    #[test]
    fn the_info_plist_declares_the_scripts_and_urls_opened() {
        let plist = include_str!("../macos/Info.plist");
        for needed in [
            "<key>CFBundleDocumentTypes</key>",
            "<string>public.shell-script</string>",
            "<string>com.apple.terminal.shell-script</string>",
            "<string>command</string>",
            "<string>tool</string>",
            "<key>CFBundleTypeRole</key>",
            "<string>Shell</string>",
            "<key>CFBundleURLTypes</key>",
            "<string>x-man-page</string>",
            "<string>ssh</string>",
            "<key>UTImportedTypeDeclarations</key>",
        ] {
            assert!(plist.contains(needed), "Info.plist lacks {needed}");
        }
        assert!(!plist.contains("<string>telnet</string>"));
        let conf = include_str!("../tauri.macos.conf.json");
        assert!(
            conf.contains(r#""infoPlist": "macos/Info.plist""#),
            "tauri.macos.conf.json merges it"
        );
    }
}
