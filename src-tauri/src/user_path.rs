//! Windows: the install folder on the user's own PATH (`HKEY_CURRENT_USER\Environment`, value `Path`), so
//! `termpaper` runs from any shell (`termpaper -w`, `-W`). The NSIS installer, which installs for the user
//! alone, adds it after an install and takes it away after an uninstall that is not an upgrade's
//! (src-tauri/windows/hooks.nsh: `--installer path-add DIR`, `--installer path-remove DIR`). The MSI, which
//! installs for the machine, uses Windows Installer's own `Environment` table instead (fragments.wxs).
//!
//! The value keeps its type (`REG_EXPAND_SZ` mostly, so its `%VARIABLES%` still expand) and every other
//! entry as it was; an entry is the folder whatever its case or a trailing backslash. Shells started after
//! the change see it: open windows are told (`WM_SETTINGCHANGE`, "Environment"), so Explorer passes the new
//! PATH to what it starts next.

#![cfg_attr(not(windows), allow(dead_code))]

use std::path::Path;

/// The folder as written into PATH: the installers' `DIR\.` form (which keeps a trailing backslash from
/// escaping a closing quote) and trailing backslashes taken off, a drive's root kept as `C:\`.
pub fn entry(dir: &Path) -> String {
    let mut s = dir.to_string_lossy().into_owned();
    if s.ends_with("\\.") || s.ends_with("/.") {
        s.pop();
    }
    while (s.ends_with('\\') || s.ends_with('/')) && s.len() > 3 {
        s.pop();
    }
    if s.len() == 2 && s.ends_with(':') {
        s.push('\\');
    }
    s
}

/// Whether a PATH entry names `dir` (an entry as `entry` writes it): case and trailing backslashes aside.
fn same(item: &str, dir: &str) -> bool {
    let trim = |s: &str| s.trim().trim_end_matches(['\\', '/']).to_lowercase();
    !item.trim().is_empty() && trim(item) == trim(dir)
}

/// `path` with `dir` added at its end; None if it is there already.
pub fn added(path: &str, dir: &str) -> Option<String> {
    if path.split(';').any(|item| same(item, dir)) {
        return None;
    }
    let kept = path.trim_end_matches(';');
    Some(if kept.trim().is_empty() {
        dir.to_string()
    } else {
        format!("{kept};{dir}")
    })
}

/// `path` without `dir`, every other entry as it was; None if it was not there.
pub fn removed(path: &str, dir: &str) -> Option<String> {
    let items: Vec<&str> = path.split(';').collect();
    let kept: Vec<&str> = items.iter().copied().filter(|i| !same(i, dir)).collect();
    (kept.len() != items.len()).then(|| kept.join(";"))
}

/// Adds the folder to the user's PATH (nothing to do if it is there): Ok(true) if it changed.
#[cfg(windows)]
pub fn add(dir: &Path) -> Result<bool, String> {
    let dir = entry(dir);
    change(|path| added(path, &dir))
}

/// Takes the folder out of the user's PATH (nothing to do if it is not there): Ok(true) if it changed.
#[cfg(windows)]
pub fn remove(dir: &Path) -> Result<bool, String> {
    let dir = entry(dir);
    change(|path| removed(path, &dir))
}

#[cfg(windows)]
fn change(edit: impl FnOnce(&str) -> Option<String>) -> Result<bool, String> {
    let (path, kind) = win::read()?;
    let Some(new) = edit(path.as_deref().unwrap_or("")) else {
        return Ok(false);
    };
    win::write(&new, kind)?;
    win::announce();
    Ok(true)
}

#[cfg(windows)]
mod win {
    use windows::core::{w, HSTRING, PCWSTR};
    use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, LPARAM, WPARAM};
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegGetValueW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_WRITE, REG_EXPAND_SZ, REG_OPTION_NON_VOLATILE, REG_SZ, REG_VALUE_TYPE, RRF_NOEXPAND,
        RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
    };

    const KEY: PCWSTR = w!("Environment");
    const NAME: PCWSTR = w!("Path");

    fn error(e: windows::Win32::Foundation::WIN32_ERROR, what: &str) -> String {
        format!(
            "{what}: {}",
            windows::core::Error::from(e.to_hresult()).message()
        )
    }

    /// The user's PATH (None if it has none) and its type (`REG_EXPAND_SZ` for a new one).
    pub fn read() -> Result<(Option<String>, REG_VALUE_TYPE), String> {
        let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
        let mut kind = REG_VALUE_TYPE::default();
        let mut bytes = 0u32;
        // SAFETY: a size query (no buffer); the out values are locals.
        let e = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                KEY,
                NAME,
                flags,
                Some(&mut kind),
                None,
                Some(&mut bytes),
            )
        };
        if e == ERROR_FILE_NOT_FOUND {
            return Ok((None, REG_EXPAND_SZ));
        }
        if e != ERROR_SUCCESS {
            return Err(error(e, "the user's PATH"));
        }
        let mut buf = vec![0u16; (bytes as usize).div_ceil(2) + 1];
        let mut bytes = (buf.len() * 2) as u32;
        // SAFETY: `buf` holds `bytes` bytes, as the call is told.
        let e = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                KEY,
                NAME,
                flags,
                Some(&mut kind),
                Some(buf.as_mut_ptr().cast()),
                Some(&mut bytes),
            )
        };
        if e != ERROR_SUCCESS {
            return Err(error(e, "the user's PATH"));
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let kind = if kind == REG_SZ {
            REG_SZ
        } else {
            REG_EXPAND_SZ
        };
        Ok((Some(String::from_utf16_lossy(&buf[..len])), kind))
    }

    pub fn write(path: &str, kind: REG_VALUE_TYPE) -> Result<(), String> {
        let mut key = HKEY::default();
        // SAFETY: `key` is a local the call writes; it is closed below.
        let e = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                KEY,
                None,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                None,
                &mut key,
                None,
            )
        };
        if e != ERROR_SUCCESS {
            return Err(error(e, "the user's environment"));
        }
        let data: Vec<u8> = path
            .encode_utf16()
            .chain(std::iter::once(0))
            .flat_map(|c| c.to_le_bytes())
            .collect();
        // SAFETY: `key` is open; `data` outlives the call.
        let e = unsafe { RegSetValueExW(key, NAME, None, kind, Some(&data)) };
        // SAFETY: opened above, closed once.
        unsafe {
            let _ = RegCloseKey(key);
        }
        if e != ERROR_SUCCESS {
            return Err(error(e, "the user's PATH"));
        }
        Ok(())
    }

    /// Tells the open windows the environment changed (Explorer then starts programs with the new PATH).
    pub fn announce() {
        let what = HSTRING::from("Environment");
        // SAFETY: `what` outlives the call; a window that hangs is given up on after the timeout.
        unsafe {
            let _ = SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                WPARAM(0),
                LPARAM(what.as_ptr() as isize),
                SMTO_ABORTIFHUNG,
                5000,
                None,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn entry_takes_off_the_installers_dot_and_trailing_backslashes() {
        let e = |s: &str| entry(&PathBuf::from(s));
        assert_eq!(
            e(r"C:\Users\a\AppData\Local\Termpaper\."),
            r"C:\Users\a\AppData\Local\Termpaper"
        );
        assert_eq!(
            e(r"C:\Program Files\Termpaper\"),
            r"C:\Program Files\Termpaper"
        );
        assert_eq!(e(r"D:\."), r"D:\");
        assert_eq!(e(r"D:\"), r"D:\");
        assert_eq!(e(r"C:\Termpaper"), r"C:\Termpaper");
    }

    #[test]
    fn added_appends_once() {
        let dir = r"C:\Tp";
        assert_eq!(added("", dir).as_deref(), Some(dir));
        assert_eq!(
            added(r"%USERPROFILE%\bin", dir).as_deref(),
            Some(r"%USERPROFILE%\bin;C:\Tp")
        );
        assert_eq!(added(r"C:\a;", dir).as_deref(), Some(r"C:\a;C:\Tp"));
        assert_eq!(added(r"C:\a;c:\tp\;C:\b", dir), None);
        assert_eq!(added(r"C:\a; C:\TP ", dir), None);
    }

    #[test]
    fn removed_keeps_every_other_entry_as_it_was() {
        let dir = r"C:\Tp";
        assert_eq!(removed(r"C:\a;C:\Tp", dir).as_deref(), Some(r"C:\a"));
        assert_eq!(
            removed(r"c:\tp\;%X%\b;;C:\c", dir).as_deref(),
            Some(r"%X%\b;;C:\c")
        );
        assert_eq!(removed(r"C:\a;C:\Tp;C:\tp", dir).as_deref(), Some(r"C:\a"));
        assert_eq!(removed(r"C:\Tp", dir).as_deref(), Some(""));
        assert_eq!(removed(r"C:\a;C:\Tpx", dir), None);
        assert_eq!(removed("", dir), None);
    }

    #[test]
    fn a_removed_entry_comes_back_where_added_puts_it() {
        let dir = r"C:\Tp";
        let before = r"%SystemRoot%\x;C:\a";
        let after = added(before, dir).unwrap();
        assert_eq!(removed(&after, dir).as_deref(), Some(before));
    }
}
