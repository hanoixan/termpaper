fn main() {
    // tauri-build copies bundle.resources (the vendored ConPTY, from
    // tauri.windows.conf.json) next to the exe in target/<profile>. It only
    // watches the config files that existed on its last run, so name this one.
    println!("cargo:rerun-if-changed=tauri.windows.conf.json");
    tauri_build::build()
}
