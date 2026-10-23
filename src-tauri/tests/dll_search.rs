//! `harden_dll_search` takes the current directory out of the DLL search order,
//! so a missing bundled `conpty.dll` cannot be picked up from wherever
//! Termpaper was started. Its own test binary: it changes the process's
//! current directory.
#![cfg(windows)]

use std::os::windows::ffi::OsStrExt;
use std::path::Path;

extern "system" {
    fn LoadLibraryW(name: *const u16) -> isize;
    fn FreeLibrary(module: isize) -> i32;
}

fn loads(name: &str) -> bool {
    let wide: Vec<u16> = std::ffi::OsStr::new(name)
        .encode_wide()
        .chain([0])
        .collect();
    unsafe {
        let module = LoadLibraryW(wide.as_ptr());
        if module != 0 {
            FreeLibrary(module);
        }
        module != 0
    }
}

#[test]
fn a_dll_in_the_current_directory_is_not_found_by_bare_name() {
    let dir = std::env::temp_dir().join(format!("termpaper-dll-search-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    // Any loadable DLL will do, under names nothing else uses.
    let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let source = Path::new(&system).join("System32").join("version.dll");
    for name in ["tp_probe_before.dll", "tp_probe_after.dll"] {
        std::fs::copy(&source, dir.join(name)).unwrap();
    }
    std::env::set_current_dir(&dir).unwrap();

    // The probe itself: without hardening, the current directory is searched.
    assert!(
        loads("tp_probe_before.dll"),
        "the probe DLL should load from the current directory before hardening"
    );

    termpaper_lib::harden_dll_search().unwrap();
    let found = loads("tp_probe_after.dll");

    // Children (OpenConsole.exe and the shells it starts) must keep the
    // default search: the hardening is for Termpaper's own process.
    std::fs::copy(&source, dir.join("tp_probe_child.dll")).unwrap();
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "child_probe", "--nocapture", "--test-threads=1"])
        .env("TP_DLL_CHILD", "1")
        .current_dir(&dir)
        .output()
        .unwrap();
    let child_out = String::from_utf8_lossy(&child.stdout).to_string();

    std::env::set_current_dir(std::env::temp_dir()).unwrap();
    for name in [
        "tp_probe_before.dll",
        "tp_probe_after.dll",
        "tp_probe_child.dll",
    ] {
        let _ = std::fs::remove_file(dir.join(name));
    }
    let _ = std::fs::remove_dir(&dir);
    assert!(
        !found,
        "a DLL in the current directory was loaded by bare name after hardening"
    );
    assert!(
        child_out.contains("CHILD_LOADED=1"),
        "a child process inherited the hardening: {child_out}"
    );
}

/// Run by the test above as a child process, in the probe's directory.
#[test]
fn child_probe() {
    if std::env::var_os("TP_DLL_CHILD").is_none() {
        return;
    }
    println!(
        "CHILD_LOADED={}",
        if loads("tp_probe_child.dll") { 1 } else { 0 }
    );
}
