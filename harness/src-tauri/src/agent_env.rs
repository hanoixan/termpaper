//! What an agent's shell added to the harness's environment, which Termpaper and the programs in its
//! panes would otherwise inherit (the owner's report of 2026-11-21: Claude Code's mascot drawn in the
//! text colour, every colour gone, in panes that inherited the agent's `NO_COLOR=1`).
//!
//! Only when the harness was started by an agent (`CLAUDECODE` or `AI_AGENT` set). Two kinds go:
//! - the agent session's markers: `CLAUDECODE`, `AI_AGENT`, the session's `CLAUDE_CODE_*` families
//!   (session, child session, bridge, messaging socket and token, IDE port; by prefix, so new members
//!   go too: `SESSION_PREFIXES`; the user's own Claude Code configuration stays) and the few others its
//!   tools set (`AGENT_MARKERS`);
//! - what its tool shells set to keep programs quiet and non-interactive (`TOOL_SETTINGS`): `NO_COLOR`,
//!   git's editor and prompts, PowerShell's execution policy, Python's console encoding, Corepack's pin,
//!   cmd's search of the current folder. These change what a program in a pane does.
//!
//! Each is kept when the user's own desktop environment has it with the same value: on Windows, the
//! registry's user and system Environment, so a user's deliberate global `NO_COLOR` or `GIT_EDITOR`
//! stays. Elsewhere there is no such record (a login shell's environment would have to be run and read,
//! with whatever the user's startup files print or ask), so the lists alone decide.
//!
//! Why lists, not the desktop's whole environment: the harness's other variables (PATH among them, which
//! names the programs a check list needs) are the ones the checks were written against, and rebuilding
//! the environment from the registry would also lose what the session added on purpose (a VS Code
//! terminal's, an SSH session's). The lists name what agents are known to add; anything else passes.

/// The agent session's own variables, besides its `CLAUDE_CODE_*` families (`SESSION_PREFIXES`).
const AGENT_MARKERS: [&str; 7] = [
    "CLAUDECODE",
    "AI_AGENT",
    "CLAUDE_PID",
    "CLAUDE_JOB_DIR",
    "CLAUDE_EFFORT",
    "CLAUDE_AGENT_SDK_VERSION",
    "ENABLE_IDE_INTEGRATION",
];

/// What an agent's tool shells set for their own commands.
const TOOL_SETTINGS: [&str; 9] = [
    "NO_COLOR",
    "GIT_EDITOR",
    "GIT_TERMINAL_PROMPT",
    "GCM_INTERACTIVE",
    "GIT_ASKPASS",
    "PSExecutionPolicyPreference",
    "PYTHONIOENCODING",
    "COREPACK_ENABLE_AUTO_PIN",
    "NoDefaultCurrentDirectoryInExePath",
];

fn same_name(a: &str, b: &str) -> bool {
    // Windows' names are case-insensitive; elsewhere the lists' names are as the agents set them.
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

/// The session's own families of `CLAUDE_CODE_*` variables (its session and child session, the bridge,
/// the messaging socket and token, the IDE's port, how it was started), by prefix so new members go too.
/// The user's own Claude Code configuration (`CLAUDE_CODE_USE_BEDROCK`, `_USE_VERTEX`, `_GIT_BASH_PATH`,
/// `_MAX_OUTPUT_TOKENS` and the like) is not among them, and stays.
const SESSION_PREFIXES: [&str; 8] = [
    "CLAUDE_CODE_SESSION",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_BRIDGE_",
    "CLAUDE_CODE_MESSAGING_",
    "CLAUDE_CODE_SSE_PORT",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_EXECPATH",
    "CLAUDE_CODE_ALT_SCREEN_FULL_REPAINT",
];

fn is_marker(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    SESSION_PREFIXES.iter().any(|p| upper.starts_with(p))
        || AGENT_MARKERS.iter().any(|m| same_name(m, name))
}

fn is_tool_setting(name: &str) -> bool {
    TOOL_SETTINGS.iter().any(|t| same_name(t, name))
}

/// The variables of `environment` to remove: none unless an agent started the harness; then each
/// marker and tool setting whose value the user's desktop (`desktop`) does not have.
pub fn removed(
    environment: &[(String, String)],
    desktop: &dyn Fn(&str) -> Option<String>,
) -> Vec<String> {
    let started_by_agent = environment
        .iter()
        .any(|(k, _)| same_name(k, "CLAUDECODE") || same_name(k, "AI_AGENT"));
    if !started_by_agent {
        return Vec::new();
    }
    environment
        .iter()
        .filter(|(k, _)| is_marker(k) || is_tool_setting(k))
        .filter(|(k, v)| desktop(k).as_deref() != Some(v.as_str()))
        .map(|(k, _)| k.clone())
        .collect()
}

/// This process's variables to remove (`removed`, with the desktop's record where there is one).
pub fn own() -> Vec<String> {
    let environment: Vec<(String, String)> = std::env::vars_os()
        .map(|(k, v)| {
            (
                k.to_string_lossy().into_owned(),
                v.to_string_lossy().into_owned(),
            )
        })
        .collect();
    removed(&environment, &desktop_value)
}

/// The value the user's desktop gives `name`: the user's Environment, else the system's. A REG_EXPAND_SZ
/// value comes expanded, as the desktop's environment has it (RegGetValueW expands it when only
/// RRF_RT_REG_SZ is asked for; asking for RRF_RT_REG_EXPAND_SZ too, without RRF_NOEXPAND, fails).
#[cfg(windows)]
fn desktop_value(name: &str) -> Option<String> {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::ERROR_MORE_DATA;
    use windows::Win32::System::Registry::{
        RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
    };
    let read = |root: HKEY, key: &str| -> Option<String> {
        let key = HSTRING::from(key);
        let value = HSTRING::from(name);
        let mut bytes: u32 = 0;
        // SAFETY: a size query, then reads into a buffer of the size said; RegGetValueW writes no more
        // than given. An expanded value can outgrow the first size: asked again with the new one.
        unsafe {
            RegGetValueW(
                root,
                &key,
                &value,
                RRF_RT_REG_SZ,
                None,
                None,
                Some(&mut bytes),
            )
            .ok()
            .ok()?;
            for _ in 0..3 {
                let mut buffer = vec![0u16; (bytes as usize).div_ceil(2)];
                let status = RegGetValueW(
                    root,
                    &key,
                    &value,
                    RRF_RT_REG_SZ,
                    None,
                    Some(buffer.as_mut_ptr().cast()),
                    Some(&mut bytes),
                );
                if status == ERROR_MORE_DATA {
                    continue;
                }
                status.ok().ok()?;
                buffer.truncate((bytes as usize) / 2);
                let text = String::from_utf16_lossy(&buffer);
                return Some(text.trim_end_matches('\0').to_string());
            }
            None
        }
    };
    read(HKEY_CURRENT_USER, "Environment").or_else(|| {
        read(
            HKEY_LOCAL_MACHINE,
            r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
        )
    })
}

#[cfg(not(windows))]
fn desktop_value(_name: &str) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn an_agents_markers_and_tool_settings_go() {
        // Claude Code's PowerShell tool's environment (the owner's report of 2026-11-21).
        let agent = env(&[
            ("PATH", "C:\\bin"),
            ("CLAUDECODE", "1"),
            ("NO_COLOR", "1"),
            ("AI_AGENT", "claude-code"),
            ("CLAUDE_CODE_MESSAGING_TOKEN", "secret"),
            ("CLAUDE_CODE_SSE_PORT", "1234"),
            ("GIT_EDITOR", "true"),
            ("PSExecutionPolicyPreference", "Bypass"),
            ("COLORTERM", "truecolor"),
        ]);
        assert_eq!(
            removed(&agent, &|_| None),
            [
                "CLAUDECODE",
                "NO_COLOR",
                "AI_AGENT",
                "CLAUDE_CODE_MESSAGING_TOKEN",
                "CLAUDE_CODE_SSE_PORT",
                "GIT_EDITOR",
                "PSExecutionPolicyPreference"
            ]
        );
    }

    #[test]
    fn what_the_desktop_has_too_stays() {
        let agent = env(&[
            ("CLAUDECODE", "1"),
            ("NO_COLOR", "1"),
            ("GIT_EDITOR", "true"),
        ]);
        let desktop = |name: &str| (name == "NO_COLOR").then(|| "1".to_string());
        assert_eq!(removed(&agent, &desktop), ["CLAUDECODE", "GIT_EDITOR"]);
        // The same name with another value is still the agent's.
        let other = |name: &str| (name == "GIT_EDITOR").then(|| "code --wait".to_string());
        assert_eq!(
            removed(&agent, &other),
            ["CLAUDECODE", "NO_COLOR", "GIT_EDITOR"]
        );
    }

    #[test]
    fn another_agent_turns_it_on_and_a_users_shell_does_not() {
        let other_agent = env(&[("AI_AGENT", "some-agent"), ("NO_COLOR", "1")]);
        assert_eq!(removed(&other_agent, &|_| None), ["AI_AGENT", "NO_COLOR"]);
        let user = env(&[
            ("NO_COLOR", "1"),
            ("CLAUDE_CODE_USE_BEDROCK", "1"),
            ("GIT_EDITOR", "vim"),
        ]);
        assert!(removed(&user, &|_| None).is_empty());
    }

    #[test]
    fn the_users_claude_code_configuration_stays_with_an_agent() {
        // The user's own CLAUDE_CODE_* settings are not the session's: they stay, while its markers go.
        let agent = env(&[
            ("CLAUDECODE", "1"),
            ("CLAUDE_CODE_USE_BEDROCK", "1"),
            ("CLAUDE_CODE_USE_VERTEX", "1"),
            ("CLAUDE_CODE_GIT_BASH_PATH", "C:\\Git\\bin\\bash.exe"),
            ("CLAUDE_CODE_MAX_OUTPUT_TOKENS", "8000"),
            ("CLAUDE_CODE_SESSION_ID", "s"),
            ("CLAUDE_CODE_BRIDGE_SESSION_ID", "b"),
            ("CLAUDE_CODE_MESSAGING_SOCKET", "m"),
            ("CLAUDE_CODE_SSE_PORT", "1234"),
        ]);
        assert_eq!(
            removed(&agent, &|_| None),
            [
                "CLAUDECODE",
                "CLAUDE_CODE_SESSION_ID",
                "CLAUDE_CODE_BRIDGE_SESSION_ID",
                "CLAUDE_CODE_MESSAGING_SOCKET",
                "CLAUDE_CODE_SSE_PORT"
            ]
        );
    }

    /// The registry read itself, against the user's real Environment: TEMP is in every Windows user's,
    /// as REG_EXPAND_SZ (`%USERPROFILE%\AppData\Local\Temp`), so it comes back expanded.
    #[cfg(windows)]
    #[test]
    fn the_desktops_value_is_read_from_the_registry_expanded() {
        let temp = desktop_value("TEMP").expect("HKCU\\Environment\\TEMP");
        assert!(!temp.is_empty());
        assert!(!temp.contains('%'), "not expanded: {temp}");
        assert!(!temp.ends_with('\0'));
        assert!(std::path::Path::new(&temp).is_absolute(), "{temp}");
        assert_eq!(desktop_value("TERMPAPER_HARNESS_NO_SUCH_VARIABLE"), None);
    }
}
