use super::refusal;
use std::path::{Path, PathBuf};

#[test]
fn a_run_connects_only_with_a_profile_apart_from_the_users_own() {
    let home = std::env::temp_dir().join("tp-home");
    let defaults = [
        home.join("com.termpaper.app"),
        home.join("Local").join("com.termpaper.app"),
    ];
    assert!(refusal(None, &defaults).unwrap().contains("no --profile"));
    // The user's own folder, one inside it, or one holding it.
    for profile in [defaults[0].clone(), defaults[1].join("data"), home.clone()] {
        assert!(
            refusal(Some(&profile), &defaults)
                .unwrap()
                .contains("the user's own"),
            "{profile:?}"
        );
    }
    let scratch: PathBuf = std::env::temp_dir().join("termpaper-harness-smoke-1");
    assert_eq!(refusal(Some(&scratch), &defaults), None);
    // A neighbor whose name only starts the same is apart.
    assert_eq!(
        refusal(
            Some(Path::new(&format!("{}-2", defaults[0].display()))),
            &defaults
        ),
        None
    );
    if cfg!(windows) {
        let shouted = PathBuf::from(defaults[0].to_string_lossy().to_uppercase());
        assert!(refusal(Some(&shouted), &defaults).is_some());
    }
}
