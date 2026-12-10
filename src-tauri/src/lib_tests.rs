use super::*;
use clap::Parser;

#[test]
fn xterm_is_told_the_bundled_conpty_rewraps_whatever_the_system() {
    // Windows 10's own ConPTY (19045) does not rewrap; the bundled one does, on any Windows.
    assert_eq!(conpty_build_for(19045, false), 19045);
    assert!(conpty_build_for(19045, true) >= 21376);
    assert_eq!(conpty_build_for(22631, true), 22631);
    assert_eq!(conpty_build_for(22631, false), 22631);
}

#[test]
fn the_launch_window_ends_with_its_window_and_with_no_other() {
    let mut launch = LaunchPending(None);
    launch.set("main", true);
    // Another window going leaves it up.
    assert!(!launch.gone("termpaper-2"));
    assert_eq!(launch.0.as_deref(), Some("main"));
    // Its own window going ends it, once.
    assert!(launch.gone("main"));
    assert!(launch.0.is_none());
    assert!(!launch.gone("main"));
    // A choice ends it too, and its window going later says nothing.
    launch.set("main", true);
    launch.set("main", false);
    assert!(!launch.gone("main"));
}

#[test]
fn each_launchs_window_has_a_label_of_its_own() {
    let labels: std::collections::HashSet<String> = (0..1000).map(|_| launch_label()).collect();
    assert_eq!(labels.len(), 1000);
    assert!(labels.iter().all(|l| l.starts_with("termpaper-")));
}

#[test]
fn a_launchs_shell_is_one_query_value() {
    assert_eq!(launch_url(None), "index.html");
    assert_eq!(
        launch_url(Some("/bin/zsh")),
        "index.html?shell=%2Fbin%2Fzsh"
    );
    assert_eq!(
        launch_url(Some("x&spawn=1")),
        "index.html?shell=x%26spawn%3D1",
        "no parameter of its own"
    );
}

#[test]
fn the_log_folder_is_tauris() {
    // The forwarding launch writes the app's log before any Tauri exists (`log_dir_early`).
    let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    assert_eq!(conf["identifier"], IDENTIFIER);
    let dir = log_dir_early().unwrap();
    assert!(dir.is_absolute());
    assert!(dir.to_string_lossy().contains(IDENTIFIER), "{dir:?}");
}

fn report_path(name: &str) -> std::path::PathBuf {
    let path = std::env::temp_dir().join(format!("termpaper-{name}-{}.json", std::process::id()));
    let _ = std::fs::remove_file(&path);
    path
}

/// The commands a handler registers, by their own names (a listed path's last segment), sorted.
fn registered(listed: &[&str]) -> Vec<String> {
    let mut names: Vec<String> = listed
        .iter()
        .map(|path| path.rsplit("::").next().unwrap().trim().to_string())
        .collect();
    names.sort();
    names
}

fn sorted(names: &[&str]) -> Vec<String> {
    let mut names: Vec<String> = names.iter().map(|n| n.to_string()).collect();
    names.sort();
    names
}

#[test]
fn the_handlers_register_the_contracts_commands() {
    // The frontend calls only contract.json's commands (src/invoke.ts): each must be here, and only them.
    assert_eq!(registered(app_commands().0), sorted(contract::APP_COMMANDS));
    assert_eq!(
        registered(harness_commands().0),
        sorted(contract::SELF_TEST_COMMANDS)
    );
}

#[test]
fn a_self_test_window_never_takes_the_focus() {
    assert!(window_takes_focus(&Args::default()));
    assert!(!window_takes_focus(&Args {
        self_test: Some("canvas".into()),
        ..Args::default()
    }));
    assert!(!window_takes_focus(&Args {
        self_test: Some("app".into()),
        ..Args::default()
    }));
}

#[test]
fn an_unfocused_run_never_takes_the_focus() {
    // An install test's run, started again so by the installer (installer.rs `relaunch_args`).
    let args = Args::parse_line(["termpaper", "--unfocused"]).unwrap();
    assert!(args.unfocused);
    assert!(!window_takes_focus(&args));
    assert!(!Args::parse_line(["termpaper"]).unwrap().unfocused);
}

#[test]
fn the_main_window_is_built_at_setup_where_its_focus_is_decided() {
    let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let window = &conf["app"]["windows"][0];
    assert_eq!(window["create"].as_bool(), Some(false));
    assert_eq!(window["label"].as_str(), Some("main"));
}

#[test]
fn the_profile_flag_parses() {
    let args =
        Args::try_parse_from(["termpaper", "--self-test", "app", "--profile", "D:/p"]).unwrap();
    assert_eq!(args.profile.as_deref(), Some("D:/p"));
    assert!(Args::try_parse_from(["termpaper", "--self-test", "canvas", "--real-input"]).is_err());
}

#[test]
fn finish_self_test_does_nothing_outside_self_test_mode() {
    let path = report_path("not-self-test");
    let args = Args {
        report: Some(path.to_string_lossy().into_owned()),
        ..Args::default()
    };
    assert_eq!(self_test_exit(&args, "{}", true), None);
    assert!(!path.exists());
}

#[test]
fn finish_self_test_writes_the_report_and_exits_with_the_result_in_self_test_mode() {
    let path = report_path("self-test");
    let args = Args {
        self_test: Some("canvas".into()),
        report: Some(path.to_string_lossy().into_owned()),
        ..Args::default()
    };
    assert_eq!(self_test_exit(&args, "{\"passed\":false}", false), Some(1));
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "{\"passed\":false}"
    );
    assert_eq!(self_test_exit(&args, "{}", true), Some(0));
    let _ = std::fs::remove_file(&path);
}
