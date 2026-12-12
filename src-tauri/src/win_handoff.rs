//! Windows: the registry values that make a terminal Windows' "Default terminal application"
//! (Settings > Privacy & security > For developers > Terminal), for Termpaper. Pure values only:
//! `win_default_terminal.rs` writes them, and `win_handoff_server.rs` answers the handoff
//! (reference/designs/default-terminal.md).
//!
//! How the handoff goes: a console program started with no console (from Explorer, Run, a
//! shortcut) starts the inbox conhost. Conhost reads `HKCU\Console\%%Startup`: `DelegationConsole`
//! names the COM class of a console host to hand the program to (`IConsoleHandoff`), and
//! `DelegationTerminal` the COM class of the terminal that host hands its pseudo console to
//! (`ITerminalHandoff3::EstablishPtyHandoff`: the terminal makes the input and output pipes and gets
//! the signal pipe, the reference handle and the two processes). Both zero: "Let Windows decide";
//! both conhost's own class: "Windows Console Host".
//!
//! Termpaper's bundled `OpenConsole.exe` (the ConPTY NuGet package's) is the Release build of
//! Windows Terminal's: it serves `IConsoleHandoff` as `OPENCONSOLE_HANDOFF` (Windows Terminal's
//! own class), and calls `ITerminalHandoff3` (checked in the binary).

use std::path::Path;

/// `DelegationConsole` / `DelegationTerminal` for "Let Windows decide".
pub const LET_WINDOWS_DECIDE: &str = "{00000000-0000-0000-0000-000000000000}";
/// Both, for "Windows Console Host" (conhost keeps the program).
#[allow(dead_code)] // the tests' (OpenConsole is checked to know it)
pub const CONHOST: &str = "{B23D10C0-E52E-411E-9D5B-C09FDF709C7D}";
/// The console host class Windows Terminal's (Release) OpenConsole.exe serves, the bundled one too.
pub const OPENCONSOLE_HANDOFF: &str = "{2EACA947-7F5F-4CFA-BA87-8F7FBEEFBE69}";
/// Windows Terminal's (Release) terminal class, for telling it apart.
#[allow(dead_code)] // the tests' (OpenConsole is checked to know it)
pub const WINDOWS_TERMINAL_HANDOFF: &str = "{E12CFF52-A866-4C77-9A90-F570A7AA2C6B}";
/// Termpaper's own terminal class: the COM server that is to answer `ITerminalHandoff3`.
pub const TERMPAPER_HANDOFF: &str = "{2FCC7C7A-49F2-4140-BAF5-A760C5F88812}";
/// `ITerminalHandoff3`, the interface the bundled OpenConsole.exe calls.
pub const ITERMINAL_HANDOFF3: &str = "{6F23DA90-15C5-4203-9DB0-64E73F1B1B00}";
/// `IConsoleHandoff`, the interface conhost calls on the console host.
#[allow(dead_code)] // the tests' (OpenConsole is checked to know it)
pub const ICONSOLE_HANDOFF: &str = "{E686C757-9A35-4A1C-B3CE-0BCC8B5C69F4}";

/// The key, under `HKEY_CURRENT_USER`, holding the two delegation values.
pub const STARTUP_KEY: &str = r"Console\%%Startup";

/// The class of Termpaper's proxy/stub for `ITerminalHandoff3` (`termpaper-handoff.dll`, beside
/// termpaper.exe; build.rs `PROXY_CLSID_IS`). Windows Terminal's own is in its package's folder, which an
/// unpackaged program may not load from, so Termpaper, the interface's server, registers this one.
pub const HANDOFF_PROXY: &str = "{C129A863-5AD0-461D-BF87-B7AF5B4D5736}";

/// Termpaper's proxy/stub DLL's file name, beside termpaper.exe.
pub const HANDOFF_PROXY_DLL: &str = "termpaper-handoff.dll";

/// Termpaper's own key, under `HKEY_CURRENT_USER`: the delegation values found when Termpaper became
/// the default, put back when it stops being it (by Settings, `--default-terminal off`, or the
/// uninstaller, which runs the latter).
pub const SAVED_KEY: &str = r"Software\Termpaper\DefaultTerminal";

/// The package family of Windows Terminal (stable), whose OpenConsole serves `OPENCONSOLE_HANDOFF`.
pub const WINDOWS_TERMINAL_FAMILY: (&str, &str) = ("Microsoft.WindowsTerminal_", "__8wekyb3d8bbwe");

/// The per-user registration that lets COM find the stub for `ITerminalHandoff3` in Termpaper: the
/// interface's proxy/stub class, and that class at `dll`.
pub fn proxy_registration(dll: &Path) -> Vec<Value> {
    let class = format!(r"Software\Classes\CLSID\{HANDOFF_PROXY}");
    let interface = format!(r"Software\Classes\Interface\{ITERMINAL_HANDOFF3}");
    vec![
        value(&interface, None, "ITerminalHandoff3"),
        value(
            format!(r"{interface}\ProxyStubClsid32"),
            None,
            HANDOFF_PROXY,
        ),
        value(&class, None, "Termpaper Terminal Handoff Proxy"),
        value(
            format!(r"{class}\InprocServer32"),
            None,
            dll.display().to_string(),
        ),
        value(
            format!(r"{class}\InprocServer32"),
            Some("ThreadingModel"),
            "Both",
        ),
    ]
}

/// The keys Termpaper's registrations made, removed when it stops being the default terminal.
pub fn registered_keys() -> Vec<String> {
    vec![
        format!(r"Software\Classes\CLSID\{TERMPAPER_HANDOFF}"),
        format!(r"Software\Classes\Interface\{ITERMINAL_HANDOFF3}"),
        format!(r"Software\Classes\CLSID\{HANDOFF_PROXY}"),
    ]
}

/// The newest Windows Terminal package for `arch` among the user's package names (the keys of
/// `AppModel\Repository\Packages`): `Microsoft.WindowsTerminal_<version>_<arch>__8wekyb3d8bbwe`.
pub fn newest_windows_terminal<'a>(names: &[&'a str], arch: &str) -> Option<&'a str> {
    let (prefix, publisher) = WINDOWS_TERMINAL_FAMILY;
    names
        .iter()
        .filter_map(|name| {
            let rest = name.strip_prefix(prefix)?.strip_suffix(publisher)?;
            let (version, a) = rest.rsplit_once('_')?;
            if !a.eq_ignore_ascii_case(arch) {
                return None;
            }
            let parts: Option<Vec<u32>> = version.split('.').map(|p| p.parse().ok()).collect();
            Some((parts?, *name))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, name)| name)
}

/// One string value (`REG_SZ`) under `HKEY_CURRENT_USER`: `name` None for the key's default value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Value {
    pub key: String,
    pub name: Option<&'static str>,
    pub data: String,
}

fn value(key: impl Into<String>, name: Option<&'static str>, data: impl Into<String>) -> Value {
    Value {
        key: key.into(),
        name,
        data: data.into(),
    }
}

/// The command COM starts Termpaper's terminal class with: the program, quoted, and `-Embedding`
/// (as COM starts every local server).
pub fn local_server_command(exe: &Path) -> String {
    format!("\"{}\" -Embedding", exe.display())
}

/// Termpaper's terminal class, registered for the user (a local server: `exe`).
pub fn class_registration(exe: &Path) -> Vec<Value> {
    let class = format!(r"Software\Classes\CLSID\{TERMPAPER_HANDOFF}");
    vec![
        value(&class, None, "Termpaper Terminal Handoff"),
        value(
            format!(r"{class}\LocalServer32"),
            None,
            local_server_command(exe),
        ),
    ]
}

/// The delegation values making Termpaper the default terminal: the bundled OpenConsole.exe as
/// the console host, Termpaper as the terminal.
pub fn delegation_to_termpaper() -> Vec<Value> {
    delegation(OPENCONSOLE_HANDOFF, TERMPAPER_HANDOFF)
}

/// The delegation values for a `console` and `terminal` class (as found before, to put back).
pub fn delegation(console: &str, terminal: &str) -> Vec<Value> {
    vec![
        value(STARTUP_KEY, Some("DelegationConsole"), console),
        value(STARTUP_KEY, Some("DelegationTerminal"), terminal),
    ]
}

/// The delegation values that undo Termpaper's: those found before it (if they were not
/// Termpaper's), else "Let Windows decide".
pub fn delegation_restored(before: Option<(&str, &str)>) -> Vec<Value> {
    match before {
        Some((console, terminal)) if !is_termpaper(terminal) => delegation(console, terminal),
        _ => delegation(LET_WINDOWS_DECIDE, LET_WINDOWS_DECIDE),
    }
}

/// Whether a `DelegationTerminal` value names Termpaper (any case, with or without braces).
pub fn is_termpaper(delegation_terminal: &str) -> bool {
    let bare = |s: &str| {
        s.trim()
            .trim_start_matches('{')
            .trim_end_matches('}')
            .to_ascii_uppercase()
    };
    bare(delegation_terminal) == bare(TERMPAPER_HANDOFF)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn com_starts_termpaper_as_a_local_server() {
        let exe = Path::new(r"C:\Users\me\AppData\Local\Termpaper\termpaper.exe");
        assert_eq!(
            class_registration(exe),
            vec![
                Value {
                    key: r"Software\Classes\CLSID\{2FCC7C7A-49F2-4140-BAF5-A760C5F88812}".into(),
                    name: None,
                    data: "Termpaper Terminal Handoff".into(),
                },
                Value {
                    key: r"Software\Classes\CLSID\{2FCC7C7A-49F2-4140-BAF5-A760C5F88812}\LocalServer32"
                        .into(),
                    name: None,
                    data: r#""C:\Users\me\AppData\Local\Termpaper\termpaper.exe" -Embedding"#
                        .into(),
                },
            ]
        );
    }

    #[test]
    fn termpaper_as_default_hands_through_openconsole_to_termpaper() {
        assert_eq!(
            delegation_to_termpaper(),
            vec![
                Value {
                    key: r"Console\%%Startup".into(),
                    name: Some("DelegationConsole"),
                    data: "{2EACA947-7F5F-4CFA-BA87-8F7FBEEFBE69}".into(),
                },
                Value {
                    key: r"Console\%%Startup".into(),
                    name: Some("DelegationTerminal"),
                    data: "{2FCC7C7A-49F2-4140-BAF5-A760C5F88812}".into(),
                },
            ]
        );
    }

    #[test]
    fn undoing_it_puts_back_what_was_there_else_lets_windows_decide() {
        let back = delegation_restored(Some((OPENCONSOLE_HANDOFF, WINDOWS_TERMINAL_HANDOFF)));
        assert_eq!(back[1].data, WINDOWS_TERMINAL_HANDOFF);
        assert_eq!(back[0].data, OPENCONSOLE_HANDOFF);
        let back = delegation_restored(Some((CONHOST, CONHOST)));
        assert_eq!(
            (back[0].data.as_str(), back[1].data.as_str()),
            (CONHOST, CONHOST)
        );
        for before in [
            None,
            Some((
                OPENCONSOLE_HANDOFF,
                "{2fcc7c7a-49f2-4140-baf5-a760c5f88812}",
            )),
        ] {
            let back = delegation_restored(before);
            assert!(
                back.iter().all(|v| v.data == LET_WINDOWS_DECIDE),
                "{before:?}"
            );
        }
    }

    #[test]
    fn every_key_written_is_one_turning_it_off_removes() {
        let keys = registered_keys();
        for v in class_registration(Path::new(r"C:	.exe")) {
            assert!(
                keys.iter().any(|k| v.key.starts_with(k.as_str())),
                "{} is never removed",
                v.key
            );
        }
    }

    #[test]
    fn the_newest_windows_terminal_for_the_machine_is_chosen() {
        let names = [
            "Microsoft.WindowsTerminal_1.25.3131.0_x64__8wekyb3d8bbwe",
            "Microsoft.WindowsTerminal_1.9.1942.0_x64__8wekyb3d8bbwe",
            "Microsoft.WindowsTerminal_1.26.1.0_arm64__8wekyb3d8bbwe",
            "Microsoft.WindowsTerminalPreview_1.27.1.0_x64__8wekyb3d8bbwe",
            "Microsoft.WindowsTerminal_1.30.0.0_x64__someoneelse",
            "Microsoft.WindowsTerminal_x_x64__8wekyb3d8bbwe",
        ];
        assert_eq!(
            newest_windows_terminal(&names, "x64"),
            Some("Microsoft.WindowsTerminal_1.25.3131.0_x64__8wekyb3d8bbwe")
        );
        assert_eq!(
            newest_windows_terminal(&names, "arm64"),
            Some("Microsoft.WindowsTerminal_1.26.1.0_arm64__8wekyb3d8bbwe")
        );
        assert_eq!(newest_windows_terminal(&names, "x86"), None);
    }

    #[test]
    fn termpapers_class_is_known_however_written() {
        assert!(is_termpaper("{2FCC7C7A-49F2-4140-BAF5-A760C5F88812}"));
        assert!(is_termpaper("2fcc7c7a-49f2-4140-baf5-a760c5f88812"));
        assert!(!is_termpaper(WINDOWS_TERMINAL_HANDOFF));
        assert!(!is_termpaper(LET_WINDOWS_DECIDE));
    }

    /// The bundled OpenConsole.exe serves the console class named here, and calls the interface
    /// named here (each GUID's bytes, as compiled in).
    #[test]
    fn the_bundled_openconsole_is_the_handoff_host_named_here() {
        let exe = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/conpty/x64/OpenConsole.exe"
        ))
        .unwrap();
        for guid in [
            OPENCONSOLE_HANDOFF,
            ITERMINAL_HANDOFF3,
            ICONSOLE_HANDOFF,
            CONHOST,
        ] {
            let bytes = guid_bytes(guid);
            assert!(
                exe.windows(16).any(|w| w == bytes),
                "{guid} is not in OpenConsole.exe"
            );
        }
    }

    /// A GUID's bytes as compiled (the first three fields little-endian).
    fn guid_bytes(guid: &str) -> [u8; 16] {
        let hex: String = guid.chars().filter(|c| c.is_ascii_hexdigit()).collect();
        let b: Vec<u8> = (0..16)
            .map(|i| u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap())
            .collect();
        [
            b[3], b[2], b[1], b[0], b[5], b[4], b[7], b[6], b[8], b[9], b[10], b[11], b[12], b[13],
            b[14], b[15],
        ]
    }
}
