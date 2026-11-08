// No console window on Windows, as Termpaper has none.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    termpaper_harness::run()
}
