//! Linux: the GTK file chooser, used where no desktop portal draws one (`file_dialog`): the
//! background image's, and a window set's. It is made, never shown: nothing appears on the desktop
//! and nothing takes the focus. It takes images in either case (window set files, for a window set),
//! over a folder it starts in, with Cancel and Open. It runs
//! as Termpaper does with no session bus (the address `sessionbus.rs` makes up to fail), where
//! asking for the portal says no at once.
//!
//! It needs a display for GTK (WSLg in WSL); with none it says SKIPPED and passes, unless
//! TERMPAPER_REQUIRE_DISPLAY=1 (scripts/ci-linux.sh sets it), when it fails. Its own main
//! (`harness = false`): GTK is used from the thread that started it.

#[cfg(not(target_os = "linux"))]
fn main() {}

#[cfg(target_os = "linux")]
fn main() {
    checks::run();
}

#[cfg(target_os = "linux")]
mod checks {
    use gtk::prelude::*;
    use std::time::{Duration, Instant};
    use termpaper_lib::file_dialog::linux::{chooser, portal_file_chooser};
    use termpaper_lib::file_dialog::{IMAGES, WINDOW_SETS};

    pub fn run() {
        // As Termpaper starts with no session bus (sessionbus.rs), before GTK: the address made up to
        // fail, and no accessibility bus.
        std::env::set_var(
            "DBUS_SESSION_BUS_ADDRESS",
            "unix:path=/dev/null/termpaper-no-session-bus",
        );
        std::env::set_var("NO_AT_BRIDGE", "1");
        if gtk::init().is_err() {
            assert!(
                std::env::var("TERMPAPER_REQUIRE_DISPLAY").as_deref() != Ok("1"),
                "gtk_file_dialog: no display for GTK, and TERMPAPER_REQUIRE_DISPLAY=1"
            );
            println!("gtk_file_dialog: SKIPPED (no display for GTK): nothing was checked");
            return;
        }
        let dir = std::env::temp_dir();
        let dialog = chooser(None, Some(&dir), &IMAGES);
        assert!(!dialog.is_visible(), "the chooser showed");
        assert_eq!(dialog.action(), gtk::FileChooserAction::Open);
        let filter = dialog.filter().expect("an image filter");
        assert_eq!(filter.name().as_deref(), Some("Images"));
        for (name, taken) in [
            ("a.png", true),
            ("b.JPG", true),
            ("c.webp", true),
            ("d.txt", false),
        ] {
            let info = gtk::FileFilterInfo::new(None, None, Some(name), None);
            assert_eq!(filter.filter(&info), taken, "{name}");
        }
        assert!(
            dialog
                .widget_for_response(gtk::ResponseType::Accept)
                .is_some(),
            "no Open button"
        );
        assert!(
            dialog
                .widget_for_response(gtk::ResponseType::Cancel)
                .is_some(),
            "no Cancel button"
        );
        let deadline = Instant::now() + Duration::from_secs(5);
        while dialog.current_folder().is_none() && Instant::now() < deadline {
            gtk::main_iteration_do(false);
        }
        assert_eq!(
            dialog.current_folder().as_deref(),
            Some(dir.as_path()),
            "not in its folder"
        );
        dialog.close();
        // A window set's: its files only.
        let sets = chooser(None, Some(&dir), &WINDOW_SETS);
        assert!(!sets.is_visible(), "the window set chooser showed");
        let filter = sets.filter().expect("a window set filter");
        assert_eq!(filter.name().as_deref(), Some("Window sets"));
        for (name, taken) in [
            ("casement 3.json", true),
            ("b.JSON", true),
            ("a.png", false),
        ] {
            let info = gtk::FileFilterInfo::new(None, None, Some(name), None);
            assert_eq!(filter.filter(&info), taken, "{name}");
        }
        sets.close();
        // The portal question on the made-up bus: no, at once (never a wait for an answer).
        let asked = Instant::now();
        assert!(!portal_file_chooser(), "a portal on a bus that cannot be");
        assert!(
            asked.elapsed() < Duration::from_secs(1),
            "the question took {:?}",
            asked.elapsed()
        );
        println!("gtk_file_dialog: ok");
    }
}
