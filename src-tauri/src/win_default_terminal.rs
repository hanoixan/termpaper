//! Windows: Termpaper as the "Default terminal application" (Settings > Privacy & security > For
//! developers > Terminal), turned on and off by Termpaper itself (Settings, `--default-terminal`): the
//! registry values `win_handoff.rs` names, written for the user, and the handoff's COM server
//! (`win_handoff_server.rs`) run by the copy of Termpaper the values name.
//!
//! It needs Windows Terminal (stable): its packaged OpenConsole is the console host the delegation names
//! (`OPENCONSOLE_HANDOFF`). The handoff's proxy/stub is Termpaper's own `termpaper-handoff.dll`, beside
//! termpaper.exe, registered for the user.

use crate::win_handoff::{self, Value};
use std::path::{Path, PathBuf};
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, WIN32_ERROR};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegEnumKeyExW, RegGetValueW, RegOpenKeyExW,
    RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ,
    RRF_RT_REG_SZ,
};

/// Where the user's packages are listed, each by its full name, with its folder (`PackageRootFolder`).
const PACKAGES_KEY: &str = r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages";

/// Why Termpaper cannot be the default terminal here.
pub const NEEDS_WINDOWS_TERMINAL: &str = "Needs Windows Terminal, whose console host hands programs to Termpaper: install it from the Microsoft Store.";

fn check(e: WIN32_ERROR, what: &str) -> Result<(), String> {
    if e == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(format!(
            "{what}: {}",
            windows::core::Error::from(e.to_hresult()).message()
        ))
    }
}

/// A string value under `HKEY_CURRENT_USER\key` (None: the key's default value); None if missing.
fn read(key: &str, name: Option<&str>) -> Option<String> {
    let key = HSTRING::from(key);
    let name = name.map(HSTRING::from);
    let name_ptr = name.as_ref().map_or(PCWSTR::null(), |n| PCWSTR(n.as_ptr()));
    let mut bytes = 0u32;
    // SAFETY: a size query (no buffer); the strings outlive the call.
    let e = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            &key,
            name_ptr,
            RRF_RT_REG_SZ,
            None,
            None,
            Some(&mut bytes),
        )
    };
    if e != ERROR_SUCCESS || bytes == 0 {
        return None;
    }
    let mut buf = vec![0u16; (bytes as usize).div_ceil(2)];
    // SAFETY: `buf` holds `bytes` bytes, as the call is told.
    let e = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            &key,
            name_ptr,
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
    };
    if e != ERROR_SUCCESS {
        return None;
    }
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    Some(String::from_utf16_lossy(&buf[..len]))
}

/// Writes each value, its key made if missing.
fn write(values: &[Value]) -> Result<(), String> {
    for v in values {
        let mut key = HKEY::default();
        // SAFETY: `key` is a local the call writes; it is closed below.
        let e = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                &HSTRING::from(v.key.as_str()),
                None,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                None,
                &mut key,
                None,
            )
        };
        check(e, &v.key)?;
        let data: Vec<u8> = v
            .data
            .encode_utf16()
            .chain(std::iter::once(0))
            .flat_map(|c| c.to_le_bytes())
            .collect();
        let name = v.name.map(HSTRING::from);
        let name_ptr = name.as_ref().map_or(PCWSTR::null(), |n| PCWSTR(n.as_ptr()));
        // SAFETY: `key` is open; `data` outlives the call.
        let e = unsafe { RegSetValueExW(key, name_ptr, None, REG_SZ, Some(&data)) };
        // SAFETY: opened above, closed once.
        unsafe {
            let _ = RegCloseKey(key);
        }
        check(e, &v.key)?;
    }
    Ok(())
}

/// Removes `key` and everything under it (nothing to do if it is not there).
fn remove(key: &str) -> Result<(), String> {
    // SAFETY: a string that outlives the call.
    let e = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, &HSTRING::from(key)) };
    if e == ERROR_FILE_NOT_FOUND {
        return Ok(());
    }
    check(e, key)
}

/// The names of the subkeys of `HKEY_CURRENT_USER\key`.
fn subkeys(key: &str) -> Vec<String> {
    let mut open = HKEY::default();
    // SAFETY: `open` is a local the call writes; closed below.
    if unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            &HSTRING::from(key),
            None,
            KEY_READ,
            &mut open,
        )
    } != ERROR_SUCCESS
    {
        return Vec::new();
    }
    let mut names = Vec::new();
    for index in 0.. {
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        // SAFETY: `buf` holds `len` characters, as the call is told.
        let e = unsafe {
            RegEnumKeyExW(
                open,
                index,
                Some(windows::core::PWSTR(buf.as_mut_ptr())),
                &mut len,
                None,
                None,
                None,
                None,
            )
        };
        if e != ERROR_SUCCESS {
            break;
        }
        names.push(String::from_utf16_lossy(&buf[..len as usize]));
    }
    // SAFETY: opened above, closed once.
    unsafe {
        let _ = RegCloseKey(open);
    }
    names
}

/// This machine's package architecture, as package names spell it.
fn arch() -> &'static str {
    match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86" => "x86",
        _ => "x64",
    }
}

/// Windows Terminal's folder, if Windows Terminal (stable) is installed for the user (its OpenConsole is
/// the console host the delegation names).
pub fn windows_terminal() -> Option<PathBuf> {
    let names = subkeys(PACKAGES_KEY);
    let refs: Vec<&str> = names.iter().map(String::as_str).collect();
    let name = win_handoff::newest_windows_terminal(&refs, arch())?;
    let root = PathBuf::from(read(
        &format!(r"{PACKAGES_KEY}\{name}"),
        Some("PackageRootFolder"),
    )?);
    root.join("OpenConsole.exe").is_file().then_some(root)
}

/// Termpaper's proxy/stub DLL, beside `exe`.
fn proxy_dll(exe: &Path) -> Result<PathBuf, String> {
    let dll = exe.with_file_name(win_handoff::HANDOFF_PROXY_DLL);
    if dll.is_file() {
        Ok(dll)
    } else {
        Err(format!("{} is missing: reinstall Termpaper", dll.display()))
    }
}

/// The delegation values as they are now: (console, terminal).
fn delegation_now() -> Option<(String, String)> {
    let console = read(win_handoff::STARTUP_KEY, Some("DelegationConsole"))?;
    let terminal = read(win_handoff::STARTUP_KEY, Some("DelegationTerminal"))?;
    Some((console, terminal))
}

/// Whether Windows hands console programs to Termpaper (any copy of it).
pub fn is_on() -> bool {
    delegation_now().is_some_and(|(_, terminal)| win_handoff::is_termpaper(&terminal))
}

/// Whether it is on and this copy of Termpaper (`exe`) is the one COM starts for the handoff.
pub fn serves_here(exe: &Path) -> bool {
    let class = format!(
        r"Software\Classes\CLSID\{}\LocalServer32",
        win_handoff::TERMPAPER_HANDOFF
    );
    is_on()
        && read(&class, None).is_some_and(|command| {
            command.eq_ignore_ascii_case(&win_handoff::local_server_command(exe))
        })
}

/// Makes Termpaper (`exe`) the default terminal: the values found before kept (unless they were
/// Termpaper's already), the handoff class and its proxy registered, the delegation written.
pub fn turn_on(exe: &Path) -> Result<(), String> {
    let terminal = windows_terminal().ok_or(NEEDS_WINDOWS_TERMINAL)?;
    if let Some((console, terminal)) =
        delegation_now().filter(|(_, t)| !win_handoff::is_termpaper(t))
    {
        write(&[
            Value {
                key: win_handoff::SAVED_KEY.into(),
                name: Some("DelegationConsole"),
                data: console,
            },
            Value {
                key: win_handoff::SAVED_KEY.into(),
                name: Some("DelegationTerminal"),
                data: terminal,
            },
        ])?;
    }
    write(&win_handoff::class_registration(exe))?;
    write(&win_handoff::proxy_registration(&proxy_dll(exe)?))?;
    write(&win_handoff::delegation_to_termpaper())?;
    crate::applog::info(&format!(
        "default terminal: on, through {}",
        terminal.display()
    ));
    Ok(())
}

/// Stops Termpaper being the default terminal: the delegation put back as it was (else "Let Windows
/// decide"), if it is Termpaper's; Termpaper's registrations removed either way.
pub fn turn_off() -> Result<(), String> {
    if is_on() {
        let saved = read(win_handoff::SAVED_KEY, Some("DelegationConsole"))
            .zip(read(win_handoff::SAVED_KEY, Some("DelegationTerminal")));
        let back =
            win_handoff::delegation_restored(saved.as_ref().map(|(c, t)| (c.as_str(), t.as_str())));
        write(&back)?;
        crate::applog::info("default terminal: off, the earlier default put back");
    }
    remove(win_handoff::SAVED_KEY)?;
    for key in win_handoff::registered_keys() {
        remove(&key)?;
    }
    Ok(())
}

/// At start, for the copy that serves the handoff (`exe`): the proxy registered again, at this copy's DLL
/// (an update may have moved it), and whether Windows Terminal is still there (logged if not: the handoff
/// cannot come).
pub fn refresh(exe: &Path) -> bool {
    if let Err(e) = proxy_dll(exe).and_then(|dll| write(&win_handoff::proxy_registration(&dll))) {
        crate::applog::warn(&format!("default terminal: the handoff's proxy: {e}"));
        return false;
    }
    let here = windows_terminal().is_some();
    if !here {
        crate::applog::warn(&format!(
            "default terminal: on, but {NEEDS_WINDOWS_TERMINAL}"
        ));
    }
    here
}
