//! Experimental features (reference/designs/feature-flags.md): each declares itself once, in contract.json's
//! experimental.flags (crate::contract::EXPERIMENTAL_FLAGS, and src/generated/contract.ts for the frontend),
//! and is off until settings.json's `experimental` section has it true:
//!
//! ```json
//! { "experimental": { "someFeature": true } }
//! ```
//!
//! The section is read once, as Termpaper starts (`init`), and the run keeps what it found: a change to the
//! file, or in Settings' Experimental section, takes effect at the next start. Every window of the run gets
//! the same answers (`window_platform`'s `experimental`, which src/experimental.ts freezes). An id the
//! section has and no flag declares is left in the file (the frontend saves it back as it was) and ignored.
//! A gated feature with its flag off is absent: no menu items, keys, commands or settings rows.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use crate::contract::{ExperimentalFlag, EXPERIMENTAL_FLAGS};

/// Each flag of `flags` as settings.json's text has it: on only where `experimental.<id>` is `true`; off
/// where it is absent, of another type, or the file is unreadable or not an object. Ids not among `flags`
/// are not in the answer.
fn from_settings_in(json: &str, flags: &[ExperimentalFlag]) -> BTreeMap<&'static str, bool> {
    let json = json.strip_prefix('\u{feff}').unwrap_or(json);
    let section = serde_json::from_str::<serde_json::Value>(json)
        .ok()
        .and_then(|v| v.get("experimental").cloned());
    flags
        .iter()
        .map(|flag| {
            let on = section
                .as_ref()
                .and_then(|s| s.get(flag.id))
                .and_then(serde_json::Value::as_bool)
                == Some(true);
            (flag.id, on)
        })
        .collect()
}

/// A run's flags, set once: later sets are refused, so what the run started with stays its answer.
struct Frozen(OnceLock<BTreeMap<&'static str, bool>>);

impl Frozen {
    const fn new() -> Self {
        Frozen(OnceLock::new())
    }

    /// Keeps `values` if nothing was kept yet: true if they were.
    fn freeze(&self, values: BTreeMap<&'static str, bool>) -> bool {
        self.0.set(values).is_ok()
    }

    /// Whether `id` is on: false until frozen, and for an id not frozen.
    fn enabled(&self, id: &str) -> bool {
        self.0
            .get()
            .and_then(|v| v.get(id))
            .copied()
            .unwrap_or(false)
    }

    fn values(&self) -> BTreeMap<String, bool> {
        self.0
            .get()
            .map(|v| v.iter().map(|(k, on)| (k.to_string(), *on)).collect())
            .unwrap_or_default()
    }
}

static RUN: Frozen = Frozen::new();

/// Reads the experimental section of settings.json once, before the first window (as `frame::init` reads
/// the window frame): the run keeps it, whatever the file says later. Each flag turned on is logged.
pub fn init(app: &tauri::AppHandle) {
    let text = crate::config::read_settings(app.clone()).unwrap_or_else(|e| {
        crate::applog::warn(&format!(
            "experimental: settings.json unreadable, every flag off for this run: {e}"
        ));
        String::new()
    });
    let values = from_settings_in(&text, EXPERIMENTAL_FLAGS);
    let on: Vec<&str> = values
        .iter()
        .filter(|(_, on)| **on)
        .map(|(id, _)| *id)
        .collect();
    if RUN.freeze(values) && !on.is_empty() {
        crate::applog::info(&format!(
            "experimental: on for this run: {} (settings.json at this start; a change applies at the next)",
            on.join(", ")
        ));
    }
}

/// Whether the experimental feature `id` is on for this run (false before `init`, and for an id no flag
/// declares). For the flags this side reads (`sides` has "rust").
#[allow(dead_code)] // No flag is read here yet.
pub fn enabled(id: &str) -> bool {
    debug_assert!(
        EXPERIMENTAL_FLAGS.iter().any(|f| f.id == id && f.rust),
        "experimental flag {id:?} is not declared for the Rust side (contract.json)"
    );
    RUN.enabled(id)
}

/// Every flag's value for this run, by id, for the frontend (`window_platform`'s `experimental`).
pub fn values() -> BTreeMap<String, bool> {
    RUN.values()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A flag for the tests alone: no flag ships for them.
    const TEST_FLAGS: &[ExperimentalFlag] = &[
        ExperimentalFlag {
            id: "testFlag",
            label: "Test flag",
            description: "For the tests.",
            ts: true,
            rust: true,
        },
        ExperimentalFlag {
            id: "otherFlag",
            label: "Other flag",
            description: "For the tests.",
            ts: false,
            rust: true,
        },
    ];

    #[test]
    fn every_flag_is_off_by_default() {
        for text in [
            "{}",
            "",
            "not json",
            "[true]",
            r#"{"experimental":true}"#,
            r#"{"experimental":[]}"#,
        ] {
            let values = from_settings_in(text, TEST_FLAGS);
            assert_eq!(values.len(), 2, "{text}");
            assert!(values.values().all(|on| !on), "{text}");
        }
    }

    #[test]
    fn a_flag_is_on_only_for_true() {
        let values = from_settings_in(
            "\u{feff}{\"fontSize\":14,\"experimental\":{\"testFlag\":true,\"otherFlag\":\"yes\"}}",
            TEST_FLAGS,
        );
        assert_eq!(values.get("testFlag"), Some(&true));
        assert_eq!(values.get("otherFlag"), Some(&false));
        let off = from_settings_in(
            r#"{"experimental":{"testFlag":false,"otherFlag":1}}"#,
            TEST_FLAGS,
        );
        assert!(off.values().all(|on| !on));
    }

    #[test]
    fn an_id_no_flag_declares_is_ignored() {
        let values = from_settings_in(
            r#"{"experimental":{"goneFlag":true,"testFlag":true}}"#,
            TEST_FLAGS,
        );
        assert_eq!(
            values.keys().copied().collect::<Vec<_>>(),
            ["otherFlag", "testFlag"]
        );
        let frozen = Frozen::new();
        frozen.freeze(values);
        assert!(!frozen.enabled("goneFlag"));
        assert!(frozen.enabled("testFlag"));
    }

    #[test]
    fn the_first_values_are_the_run_s() {
        let frozen = Frozen::new();
        assert!(!frozen.enabled("testFlag"), "off until frozen");
        assert!(frozen.values().is_empty());
        assert!(frozen.freeze(from_settings_in(
            r#"{"experimental":{"testFlag":true}}"#,
            TEST_FLAGS
        )));
        // settings.json changed since: the run keeps what it started with.
        assert!(!frozen.freeze(from_settings_in(
            r#"{"experimental":{"testFlag":false}}"#,
            TEST_FLAGS
        )));
        assert!(frozen.enabled("testFlag"));
        assert_eq!(frozen.values().get("testFlag"), Some(&true));
    }

    #[test]
    fn the_declared_flags_are_well_formed() {
        // build.rs refuses a contract.json with a bad flag; this checks what it wrote.
        let mut ids = std::collections::BTreeSet::new();
        for flag in EXPERIMENTAL_FLAGS {
            assert!(ids.insert(flag.id), "{} twice", flag.id);
            assert!(flag.ts || flag.rust, "{} is read by neither side", flag.id);
            assert!(
                !flag.label.is_empty() && !flag.description.is_empty(),
                "{}",
                flag.id
            );
        }
    }
}
