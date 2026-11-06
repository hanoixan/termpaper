//! Linux: the platform's chrome colour from the GTK theme (`chrome::linux::gtk_title_bar`). A header bar
//! set as an unshown window's title bar is drawn into an image, under Adwaita and under its dark variant:
//! each gives an opaque colour, the dark one darker.
//!
//! Nothing is shown on the desktop. Needs a display for GTK (WSLg in WSL); with none it says SKIPPED and
//! passes, unless TERMPAPER_REQUIRE_DISPLAY=1 (scripts/ci-wsl.sh sets it). GNOME's own settings are kept
//! out (GSETTINGS_BACKEND=memory): its colour scheme is not this test's.
//! Its own main (`harness = false`): GTK is used from the thread that started it.

#[cfg(not(target_os = "linux"))]
fn main() {}

#[cfg(target_os = "linux")]
fn main() {
    use gtk::prelude::*;
    use termpaper_lib::chrome::{linux::gtk_title_bar, Rgb};
    std::env::set_var("GSETTINGS_BACKEND", "memory");
    if gtk::init().is_err() {
        assert!(
            std::env::var("TERMPAPER_REQUIRE_DISPLAY").as_deref() != Ok("1"),
            "gtk_chrome: no display for GTK, and TERMPAPER_REQUIRE_DISPLAY=1"
        );
        println!("gtk_chrome: SKIPPED (no display for GTK): nothing was checked");
        return;
    }
    let settings = gtk::Settings::default().expect("GTK's settings");
    settings.set_gtk_theme_name(Some("Adwaita"));
    settings.set_gtk_application_prefer_dark_theme(false);
    let light = gtk_title_bar().expect("Adwaita's title bar drew nothing");
    settings.set_gtk_application_prefer_dark_theme(true);
    let dark = gtk_title_bar().expect("Adwaita's dark title bar drew nothing");
    let level = |Rgb(r, g, b): Rgb| u32::from(r) + u32::from(g) + u32::from(b);
    println!(
        "gtk_chrome: Adwaita's title bar {}, its dark variant's {}",
        light.hex(),
        dark.hex()
    );
    assert!(
        level(light) > 3 * 160,
        "Adwaita's title bar {} is not light",
        light.hex()
    );
    assert!(
        level(dark) < 3 * 100,
        "Adwaita's dark title bar {} is not dark",
        dark.hex()
    );
}
