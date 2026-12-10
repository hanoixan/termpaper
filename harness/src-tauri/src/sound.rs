//! `harness.playSound` and `harness.stopSound`: a sound file (beat.rs's) played through the system's
//! default output while a step listens for it through Termpaper's capture of the system's sound. On
//! Windows by winmm's PlaySoundW in the harness's own process (asynchronous: no program started, no
//! console); on macOS by `afplay`; on Linux (WSL too) by `paplay`, else `pw-play`, else `aplay`, each a
//! helper (spawn.rs). One sound at a time: a new one stops the last. The run's end stops it (lib.rs).

use std::path::Path;
#[cfg(not(windows))]
use std::path::PathBuf;
use std::sync::Mutex;

/// What plays now: the player's name, and on Linux and macOS its process.
struct Playing {
    player: &'static str,
    #[cfg(not(windows))]
    child: std::process::Child,
}

static PLAYING: Mutex<Option<Playing>> = Mutex::new(None);

fn playing() -> std::sync::MutexGuard<'static, Option<Playing>> {
    PLAYING.lock().unwrap_or_else(|e| e.into_inner())
}

/// The players tried, in order, on this system.
#[cfg(not(windows))]
fn players() -> &'static [&'static str] {
    if cfg!(target_os = "macos") {
        &["afplay"]
    } else {
        &["paplay", "pw-play", "aplay"]
    }
}

/// `name` on PATH (or, on macOS, in /usr/bin, where afplay is), if it is there.
#[cfg(not(windows))]
fn find(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .chain(std::iter::once(PathBuf::from("/usr/bin")))
        .map(|dir| dir.join(name))
        .find(|p| p.is_file())
}

/// Plays `file` (a WAV) through the default output, without waiting; whatever played before stops.
/// The player's name, or why it cannot play.
pub fn play(file: &Path) -> Result<&'static str, String> {
    stop();
    let started = start(file)?;
    let player = started.player;
    *playing() = Some(started);
    Ok(player)
}

#[cfg(windows)]
fn start(file: &Path) -> Result<Playing, String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_FILENAME, SND_NODEFAULT};
    let wide: Vec<u16> = file.as_os_str().encode_wide().chain([0]).collect();
    // SND_ASYNC: it returns at once, the sound playing on winmm's own thread; SND_NODEFAULT: a file it
    // cannot play is an error, not the system's default sound.
    // SAFETY: `wide` is a NUL-terminated UTF-16 path that outlives the call; SND_FILENAME copies it.
    let ok = unsafe {
        PlaySoundW(
            PCWSTR(wide.as_ptr()),
            None,
            SND_FILENAME | SND_ASYNC | SND_NODEFAULT,
        )
    };
    if ok.as_bool() {
        Ok(Playing {
            player: "PlaySoundW",
        })
    } else {
        Err(format!(
            "PlaySoundW could not play {} (no output device, or the file unreadable)",
            file.display()
        ))
    }
}

#[cfg(not(windows))]
fn start(file: &Path) -> Result<Playing, String> {
    use std::process::Stdio;
    let tried = players();
    let (player, program) = tried
        .iter()
        .find_map(|p| find(p).map(|path| (*p, path)))
        .ok_or_else(|| {
            format!(
                "no player found to play the sound with (looked for {} on PATH)",
                tried.join(", ")
            )
        })?;
    let child = crate::spawn::helper(&program)
        .arg(file)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("{player} did not start: {e}"))?;
    Ok(Playing { player, child })
}

/// Stops the sound playing, if one is: the player's name, or None when nothing was started.
pub fn stop() -> Option<&'static str> {
    let was = playing().take()?;
    #[cfg(windows)]
    // SAFETY: a null sound name is PlaySoundW's documented way to stop.
    unsafe {
        use windows::core::PCWSTR;
        use windows::Win32::Media::Audio::{PlaySoundW, SND_FLAGS};
        // No sound named: whatever this process plays stops.
        let _ = PlaySoundW(PCWSTR::null(), None, SND_FLAGS(0));
    }
    #[cfg(not(windows))]
    {
        let mut child = was.child;
        // The harness's own player: ended if it still plays, and reaped either way.
        if matches!(child.try_wait(), Ok(None)) {
            let _ = child.kill();
        }
        let _ = child.wait();
    }
    Some(was.player)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stopping_with_nothing_playing_stops_nothing() {
        assert_eq!(stop(), None);
    }

    #[cfg(not(windows))]
    #[test]
    fn players_are_looked_for_in_order() {
        let tried = players();
        if cfg!(target_os = "macos") {
            assert_eq!(tried, ["afplay"]);
        } else {
            assert_eq!(tried, ["paplay", "pw-play", "aplay"]);
        }
        assert!(find("sh").is_some());
        assert!(find("no-such-player-anywhere").is_none());
    }
}
