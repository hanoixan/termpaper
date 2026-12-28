//! Managed SSH hosts (experimental flag `sshHosts`): the hosts named in `~/.ssh/config` offered as shells
//! under an SSH heading, each starting `ssh <host>`; a host's prompt marks (the local bash hook sent at
//! login as the remote command, nothing written on the remote) and its tmux session per pane, as its
//! entry in the user's shells file says (`sshMarks`, `sshTmux`).

use crate::shell_config::{Entry, Ssh};

/// The heading SSH hosts are listed under.
pub const GROUP: &str = "SSH";

/// The concrete hosts `Host` lines name in an ssh config's text: patterns (`*`, `?`, `!`) left out,
/// each once, in the file's order. `Include` is not followed.
pub fn hosts_in(text: &str) -> Vec<String> {
    let mut hosts: Vec<String> = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('#') || line.is_empty() {
            continue;
        }
        // `Host a b`, `Host=a`, `host a`: the keyword is not case sensitive.
        let (keyword, rest) = match line.find(|c: char| c.is_whitespace() || c == '=') {
            Some(at) => (
                &line[..at],
                line[at..].trim_start_matches(|c: char| c.is_whitespace() || c == '='),
            ),
            None => continue,
        };
        if !keyword.eq_ignore_ascii_case("host") {
            continue;
        }
        for host in rest.split_whitespace().map(|h| h.trim_matches('"')) {
            let usable = !host.is_empty()
                && !host.starts_with('-')
                && !host.contains(['*', '?', '!'])
                && host.len() <= 200
                && host
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "._-@:[]".contains(c));
            if usable && !hosts.iter().any(|h| h == host) {
                hosts.push(host.to_string());
            }
        }
    }
    hosts
}

/// A shells-file id for `host`: `ssh-` and the host, other characters as `_`, at most 64.
pub fn id_for(host: &str) -> String {
    let mut id: String = format!("ssh-{host}")
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || "._-".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    id.truncate(64);
    id
}

/// The shell entries for `hosts`: `ssh` found on PATH, after the other shells.
pub fn entries(hosts: &[String], config: Option<&std::path::Path>) -> Vec<Entry> {
    hosts
        .iter()
        .map(|host| Entry {
            // A config other than ssh's own is given to ssh as well.
            args: config.map(|c| vec!["-F".into(), c.display().to_string()]),
            id: id_for(host),
            name: Some(host.clone()),
            command: Some("ssh".into()),
            group: Some(GROUP.into()),
            ssh_host: Some(host.clone()),
            order: Some(1000.0),
            ..Entry::default()
        })
        .collect()
}

/// Names another ssh config to read (the harness's checks): a relative path is in the config folder.
const CONFIG_ENV: &str = "TERMPAPER_SSH_CONFIG";

/// The entries for the user's `~/.ssh/config` (or `TERMPAPER_SSH_CONFIG`'s, relative to `data`, the
/// config folder), while the flag is on; none when it cannot be read.
pub fn from_home(data: Option<&std::path::Path>) -> Vec<Entry> {
    if !crate::experimental::enabled("sshHosts") {
        return Vec::new();
    }
    let named = std::env::var_os(CONFIG_ENV);
    let file = match &named {
        Some(named) => match data {
            Some(data) => data.join(named),
            None => std::path::PathBuf::from(named),
        },
        None => {
            let Some(home) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
            else {
                return Vec::new();
            };
            std::path::PathBuf::from(home).join(".ssh").join("config")
        }
    };
    match std::fs::read_to_string(&file) {
        Ok(text) => entries(&hosts_in(&text), named.is_some().then_some(file.as_path())),
        Err(_) => Vec::new(),
    }
}

/// `s` quoted for a POSIX shell.
fn quoted(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// What the remote runs: with marks, bash with the prompt hook in `PROMPT_COMMAND`; with tmux, that (or
/// the login shell) in the pane's own session, attached again on a reconnect. None for a plain login.
pub fn remote_command(ssh: &Ssh, pane_id: &str, hook: &str) -> Option<String> {
    let shell = ssh
        .marks
        .unwrap_or(false)
        .then(|| format!("export PROMPT_COMMAND={}; exec bash -l", quoted(hook)));
    if ssh.tmux {
        let session: String = format!("termpaper-{pane_id}")
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let tmux = match shell {
            Some(inner) => format!(
                "exec tmux new -A -s {session} {}",
                quoted(&format!("bash -c {}", quoted(&inner)))
            ),
            None => format!("exec tmux new -A -s {session}"),
        };
        // Through the login shell: ssh's remote command gets no profile, so a tmux on a PATH set there
        // (Homebrew's, on a Mac) would not be found.
        return Some(format!("exec \"$SHELL\" -lc {}", quoted(&tmux)));
    }
    shell
}

/// The arguments `ssh` starts with for `ssh` in pane `pane_id`: a terminal asked for when a remote
/// command is given, then `--` before the host, so no host is read as an option.
pub fn args(ssh: &Ssh, pane_id: &str, hook: &str) -> Vec<String> {
    let mut args = ssh.options.clone();
    match remote_command(ssh, pane_id, hook) {
        Some(command) => args.extend(["-t".into(), "--".into(), ssh.host.clone(), command]),
        None => args.extend(["--".into(), ssh.host.clone()]),
    }
    args
}

/// `text` (the user's shells file, or none) with `key` set to `value` in the entry `id`, the entry added
/// when the file has none. An error for a file that is not a shells file, so it is never overwritten.
pub fn with_option(text: Option<&str>, id: &str, key: &str, value: bool) -> Result<String, String> {
    use serde_json::{json, Value};
    if !matches!(key, "sshMarks" | "sshTmux") {
        return Err(format!("{key} is not an SSH host's option"));
    }
    let mut top: Value = match text.map(|t| t.strip_prefix('\u{feff}').unwrap_or(t)) {
        None => json!({ "shells": [] }),
        Some(t) if t.trim().is_empty() => json!({ "shells": [] }),
        Some(t) => serde_json::from_str(t)
            .map_err(|e| format!("the shells file is not valid JSON: {e}"))?,
    };
    let Some(list) = top.get_mut("shells").and_then(Value::as_array_mut) else {
        return Err("the shells file has no \"shells\" list".into());
    };
    match list
        .iter_mut()
        .find(|e| e.get("id").and_then(Value::as_str) == Some(id))
    {
        Some(Value::Object(entry)) => {
            entry.insert(key.into(), Value::Bool(value));
        }
        Some(_) => return Err(format!("the shells file's \"{id}\" is not an object")),
        None => list.push(json!({ "id": id, key: value })),
    }
    serde_json::to_string_pretty(&top)
        .map(|t| t + "\n")
        .map_err(|e| e.to_string())
}

/// Sets an SSH host's option (`sshMarks` or `sshTmux`) in the user's shells file; refused while the flag
/// is off. The file watcher lists the shells again.
#[tauri::command]
pub fn set_ssh_host_option(
    app: tauri::AppHandle,
    id: String,
    key: String,
    value: bool,
) -> Result<(), String> {
    if !crate::experimental::enabled("sshHosts") {
        return Err("SSH hosts are an experimental feature that is off".into());
    }
    if !id.starts_with("ssh-") {
        return Err("not an SSH host".into());
    }
    let file = crate::shell::list(&app)
        .user_file
        .ok_or("there is no config folder")?;
    let text = match std::fs::read_to_string(&file) {
        Ok(t) => Some(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.to_string()),
    };
    let new = with_option(text.as_deref(), &id, &key, value)?;
    crate::config::write_atomic(&file, &new).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_option_is_set_in_the_hosts_entry_added_if_need_be() {
        let made = with_option(None, "ssh-web", "sshMarks", true).unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&made).unwrap(),
            serde_json::json!({ "shells": [{ "id": "ssh-web", "sshMarks": true }] })
        );
        let mine =
            r#"{ "shells": [{ "id": "ssh-web", "hidden": false }, { "id": "x" }], "other": 1 }"#;
        let set: serde_json::Value =
            serde_json::from_str(&with_option(Some(mine), "ssh-web", "sshTmux", true).unwrap())
                .unwrap();
        assert_eq!(
            set["shells"][0],
            serde_json::json!({ "id": "ssh-web", "hidden": false, "sshTmux": true })
        );
        assert_eq!(set["other"], 1);
        assert!(with_option(Some("{ nope"), "ssh-web", "sshMarks", true).is_err());
        assert!(with_option(Some("{}"), "ssh-web", "sshMarks", true).is_err());
        assert!(with_option(None, "ssh-web", "command", true).is_err());
    }

    #[test]
    fn hosts_are_the_concrete_names_of_host_lines() {
        let text = "# mine\nHost web db\n  HostName 10.0.0.2\nhost=build.example.com\nHost * !bad\nHost dev-?\n\nMatch host x\nHost web \"quoted\" -oops\n";
        assert_eq!(hosts_in(text), ["web", "db", "build.example.com", "quoted"]);
    }

    #[test]
    fn hosts_become_shell_entries_under_the_ssh_heading() {
        let e = &entries(&["a.b:22".into()], None)[0];
        assert_eq!(e.args, None);
        let other = &entries(&["h".into()], Some(std::path::Path::new("cfg")))[0];
        assert_eq!(other.args, Some(vec!["-F".to_string(), "cfg".to_string()]));
        assert_eq!(e.id, "ssh-a.b_22");
        assert_eq!(e.group.as_deref(), Some(GROUP));
        assert_eq!(e.command.as_deref(), Some("ssh"));
        assert_eq!(e.ssh_host.as_deref(), Some("a.b:22"));
    }

    #[test]
    fn the_remote_command_carries_the_hook_and_the_tmux_session() {
        let plain = Ssh {
            host: "web".into(),
            options: vec![],
            marks: None,
            tmux: false,
        };
        assert_eq!(args(&plain, "p1", "h"), ["--", "web"]);
        let other = Ssh {
            options: vec!["-F".into(), "cfg".into()],
            ..plain.clone()
        };
        assert_eq!(args(&other, "p1", "h"), ["-F", "cfg", "--", "web"]);
        let marks = Ssh {
            marks: Some(true),
            ..plain.clone()
        };
        assert_eq!(
            args(&marks, "p1", "echo 'x'"),
            [
                "-t",
                "--",
                "web",
                r#"export PROMPT_COMMAND='echo '\''x'\'''; exec bash -l"#
            ]
        );
        let tmux = Ssh {
            tmux: true,
            ..plain.clone()
        };
        assert_eq!(
            remote_command(&tmux, "p/1", "h").unwrap(),
            r#"exec "$SHELL" -lc 'exec tmux new -A -s termpaper-p_1'"#
        );
        let both = Ssh {
            tmux: true,
            marks: Some(true),
            ..plain
        };
        assert!(remote_command(&both, "p1", "h")
            .unwrap()
            .starts_with(r#"exec "$SHELL" -lc 'exec tmux new -A -s termpaper-p1 '\''bash -c "#));
    }
}
