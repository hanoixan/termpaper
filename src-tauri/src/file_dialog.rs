//! The background image's file dialog (Settings' Load).
//!
//! rfd's: the system's own on Windows and macOS. On Linux rfd asks the XDG desktop portal over the
//! session bus, and, when that fails, runs `zenity`; with neither it shows nothing and says nothing
//! (it returns no file, as for a cancel). A desktop with a portal (perfbox's KDE, GNOME) keeps the
//! portal's dialog. Without one, GTK's own file chooser opens instead, over the window: WSL without
//! systemd has no session bus (`sessionbus.rs` gives GLib an address that fails at once), and WSLg
//! with a bus has no portal running.

use std::path::PathBuf;

/// The files offered, as rfd's filter and GTK's patterns take them.
pub const IMAGE_EXTENSIONS: [&str; 6] = ["png", "jpg", "jpeg", "gif", "webp", "bmp"];

/// A file chosen, or None for a cancel (or, from rfd, a dialog that could not open).
pub async fn pick_image(window: tauri::WebviewWindow, dir: Option<PathBuf>) -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    {
        let address = std::env::var_os("DBUS_SESSION_BUS_ADDRESS");
        let portal = tauri::async_runtime::spawn_blocking(move || {
            linux::use_portal(address.as_deref(), linux::portal_file_chooser)
        })
        .await
        .unwrap_or(false);
        if !portal {
            crate::applog::log("file dialog: no desktop portal's file chooser; GTK's own");
            return linux::pick(&window, dir).await;
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = &window;
    let mut dialog = rfd::AsyncFileDialog::new().add_filter("Images", &IMAGE_EXTENSIONS);
    if let Some(dir) = dir {
        dialog = dialog.set_directory(dir);
    }
    dialog.pick_file().await.map(|f| f.path().to_path_buf())
}

#[cfg(target_os = "linux")]
pub mod linux {
    use super::IMAGE_EXTENSIONS;
    use gtk::prelude::*;
    use std::ffi::OsStr;
    use std::path::{Path, PathBuf};

    /// How long the portal has to say it has a file chooser (it may be started for the question).
    const PORTAL_WAIT_MS: i32 = 3000;

    /// Whether rfd's portal dialog can show: a session bus that is not the one `sessionbus.rs` made up
    /// to fail, and on it a portal with a file chooser (`probe`, only asked then).
    pub fn use_portal(address: Option<&OsStr>, probe: impl FnOnce() -> bool) -> bool {
        if address.is_some_and(|a| a == crate::sessionbus::NO_BUS_ADDRESS) {
            return false;
        }
        probe()
    }

    /// Whether the session bus has the desktop portal's file chooser: its `version`, which the portal
    /// has only with a backend that draws the dialog. GLib finds the bus as it does for GTK (never an
    /// autolaunch: `sessionbus.rs` saw to that before GTK started).
    pub fn portal_file_chooser() -> bool {
        let Ok(bus) =
            gtk::gio::bus_get_sync(gtk::gio::BusType::Session, None::<&gtk::gio::Cancellable>)
        else {
            return false;
        };
        bus.call_sync(
            Some("org.freedesktop.portal.Desktop"),
            "/org/freedesktop/portal/desktop",
            "org.freedesktop.DBus.Properties",
            "Get",
            Some(&("org.freedesktop.portal.FileChooser", "version").to_variant()),
            None,
            gtk::gio::DBusCallFlags::NONE,
            PORTAL_WAIT_MS,
            None::<&gtk::gio::Cancellable>,
        )
        .is_ok()
    }

    /// GTK's file chooser for an image, over `parent`, in `dir`. Not shown.
    pub fn image_chooser(
        parent: Option<&gtk::Window>,
        dir: Option<&Path>,
    ) -> gtk::FileChooserDialog {
        let dialog = gtk::FileChooserDialog::with_buttons(
            Some("Background image"),
            parent,
            gtk::FileChooserAction::Open,
            &[
                ("_Cancel", gtk::ResponseType::Cancel),
                ("_Open", gtk::ResponseType::Accept),
            ],
        );
        dialog.set_modal(true);
        let filter = gtk::FileFilter::new();
        filter.set_name(Some("Images"));
        for ext in IMAGE_EXTENSIONS {
            filter.add_pattern(&format!("*.{ext}"));
            filter.add_pattern(&format!("*.{}", ext.to_uppercase()));
        }
        dialog.add_filter(filter);
        if let Some(dir) = dir {
            dialog.set_current_folder(dir);
        }
        dialog
    }

    /// GTK's dialog, on the main thread; the file chosen, None for a cancel or a dialog closed.
    pub async fn pick(window: &tauri::WebviewWindow, dir: Option<PathBuf>) -> Option<PathBuf> {
        let (tx, rx) = std::sync::mpsc::channel::<Option<PathBuf>>();
        let target = window.clone();
        let shown = window.run_on_main_thread(move || {
            let parent = target.gtk_window().ok();
            let dialog = image_chooser(parent.as_ref().map(|w| w.upcast_ref()), dir.as_deref());
            dialog.connect_response(move |dialog, response| {
                let file = (response == gtk::ResponseType::Accept)
                    .then(|| dialog.filename())
                    .flatten();
                // A second response (the close below) finds the receiver's answer already sent.
                let _ = tx.send(file);
                dialog.close();
            });
            dialog.show();
        });
        if let Err(e) = shown {
            crate::applog::log(&format!("file dialog: could not show GTK's: {e}"));
            return None;
        }
        tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
            .await
            .ok()
            .flatten()
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn no_portal_on_the_bus_address_made_up_to_fail_and_the_bus_is_not_asked() {
            let made_up = OsStr::new(crate::sessionbus::NO_BUS_ADDRESS);
            assert!(!use_portal(Some(made_up), || panic!("the bus was asked")));
        }

        #[test]
        fn a_real_bus_is_asked_for_the_portal() {
            let bus = OsStr::new("unix:path=/run/user/1000/bus");
            assert!(use_portal(Some(bus), || true));
            assert!(!use_portal(Some(bus), || false));
            assert!(use_portal(None, || true));
        }
    }
}
