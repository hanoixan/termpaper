//! What an agent's shell added to the harness's environment, which Termpaper and the programs in its
//! panes would otherwise inherit (the owner's report of 2026-11-21: Claude Code's mascot drawn in the
//! text colour, every colour gone, in panes that inherited the agent's `NO_COLOR=1`).
//!
//! Only when the harness was started by an agent (`CLAUDECODE` or `AI_AGENT` set). Two kinds go:
//! - the agent session's markers: `CLAUDECODE`, `AI_AGENT`, every `CLAUDE_CODE_*` (session, child
//!   session, bridge, messaging socket and token, IDE port; by prefix, so new ones go too) and the few
//!   others its tools set (`AGENT_MARKERS`);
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

/// The agent session's own variables, besides every `CLAUDE_CODE_*`.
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

fn is_marker(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    upper.starts_with("CLAUDE_CODE_") || AGENT_MARKERS.iter().any(|m| same_name(m, name))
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

/// The value the user's desktop gives `name`: the user's Environment, else the system's.
#[cfg(windows)]
fn desktop_value(name: &str) -> Option<String> {
    use windows::core::HSTRING;
    use windows::Win32::System::Registry::{
        RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_EXPAND_SZ,
        RRF_RT_REG_SZ,
    };
    let read = |root: HKEY, key: &str| -> Option<String> {
        let key = HSTRING::from(key);
        let value = HSTRING::from(name);
        let mut bytes: u32 = 0;
        // SAFETY: a size query, then a read into a buffer of that size; RegGetValueW writes no more than given.
        unsafe {
            RegGetValueW(
                root,
                &key,
                &value,
                RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ,
                None,
                None,
                Some(&mut bytes),
            )
            .ok()
            .ok()?;
            let mut buffer = vec![0u16; (bytes as usize).div_ceil(2)];
            RegGetValueW(
                root,
                &key,
                &value,
                RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ,
                None,
                Some(buffer.as_mut_ptr().cast()),
                Some(&mut bytes),
            )
            .ok()
            .ok()?;
            let text = String::from_utf16_lossy(&buffer);
            Some(text.trim_end_matches('\0').to_string())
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
}
