//! The soak test's plan (harness/soak/soak.json): the shell each platform's windows run, the full-screen
//! programs to look for, and the three windows' loops, each a setup, a cycle run over and over and a
//! recovery after a failed cycle. Their commands are Termpaper's methods (as a check list's) and the
//! soak's own (`soak.*`, engine.rs).

use crate::checklist::{Platform, PLATFORMS, TERMPAPER_METHODS};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::path::Path;

/// The soak's own methods (engine.rs `Loop::soak`).
pub const SOAK_METHODS: [&str; 7] = [
    // The workload in a pane: its lines, its question answered by typing, the full-screen program.
    "soak.workload",
    // A window opened in the run's shell, whose label is {{opened}} from then on; and closed again.
    "soak.openWindow",
    "soak.closeWindow",
    // Tabs closed from the last until `count` are left; panes of a tab likewise.
    "soak.closeTabsTo",
    "soak.closePanesTo",
    // Text typed into a pane a character at a time.
    "soak.type",
    "soak.wait",
];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SoakConfig {
    pub name: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    /// The shell the windows run: the first of `app.shells` whose path matches, per platform.
    pub shells: Vec<Choice>,
    /// The full-screen program: the first of these that `app.which` finds, per platform; none, and the
    /// workload skips it.
    #[serde(default)]
    pub fullscreen: Vec<Choice>,
    pub loops: Vec<LoopPlan>,
}

/// A choice kept to some platforms: a regular expression for a shell's path, or a program.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Choice {
    pub platforms: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub program: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct LoopPlan {
    pub id: String,
    pub title: String,
    /// `main`, or `new`: a window opened for it at the start.
    pub window: String,
    #[serde(default)]
    pub setup: Vec<SoakCommand>,
    pub cycle: Vec<SoakCommand>,
    #[serde(default)]
    pub recover: Vec<SoakCommand>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SoakCommand {
    pub method: String,
    #[serde(default = "empty_object")]
    pub params: Value,
    /// A regular expression the result must match (as a check list's).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expect: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platforms: Option<Vec<String>>,
    /// A failure is counted, and the cycle goes on.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub optional: bool,
    /// Only when this name has a value here (`fullscreen`: a full-screen program was found).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<String>,
}

fn empty_object() -> Value {
    Value::Object(Default::default())
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 32
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn check_platforms(what: &str, list: &[String]) -> Result<(), String> {
    if list.is_empty() {
        return Err(format!("{what}: platforms is empty"));
    }
    match list.iter().find(|p| !PLATFORMS.contains(&p.as_str())) {
        Some(p) => Err(format!("{what}: no platform {p}")),
        None => Ok(()),
    }
}

impl SoakCommand {
    pub fn applies(&self, platform: &Platform) -> bool {
        self.platforms.as_ref().is_none_or(|list| {
            list.iter()
                .any(|p| *p == platform.os || (platform.wsl && p == "wsl"))
        })
    }
}

impl Choice {
    pub fn applies(&self, platform: &Platform) -> bool {
        self.platforms
            .iter()
            .any(|p| *p == platform.os || (platform.wsl && p == "wsl"))
    }
}

impl SoakConfig {
    pub fn load(path: &Path) -> Result<SoakConfig, String> {
        let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
        SoakConfig::parse(&text).map_err(|e| format!("{}: {e}", path.display()))
    }

    pub fn parse(text: &str) -> Result<SoakConfig, String> {
        let config: SoakConfig = serde_json::from_str(text).map_err(|e| e.to_string())?;
        config.validate()?;
        Ok(config)
    }

    pub fn validate(&self) -> Result<(), String> {
        if !valid_id(&self.name) {
            return Err(format!(
                "name {:?}: lower-case letters, digits and -",
                self.name
            ));
        }
        if self.loops.is_empty() {
            return Err("no loops".into());
        }
        for (i, c) in self.shells.iter().chain(&self.fullscreen).enumerate() {
            check_platforms(&format!("choice {i}"), &c.platforms)?;
            match (&c.path, &c.program) {
                (Some(path), None) => {
                    regex::Regex::new(path).map_err(|e| format!("choice {i}: {e}"))?;
                }
                (None, Some(_)) => {}
                _ => {
                    return Err(format!(
                        "choice {i}: a path (a shell's) or a program, one of them"
                    ))
                }
            }
        }
        if self.shells.iter().any(|c| c.path.is_none())
            || self.fullscreen.iter().any(|c| c.program.is_none())
        {
            return Err(
                "a shell is chosen by its path, a full-screen program by its program".into(),
            );
        }
        let mut seen = HashSet::new();
        if self.loops.iter().filter(|l| l.window == "main").count() != 1 {
            return Err("one loop, and only one, runs in the main window".into());
        }
        for l in &self.loops {
            let what = format!("loop {}", l.id);
            if !valid_id(&l.id) || !seen.insert(l.id.as_str()) {
                return Err(format!(
                    "{what}: a unique id of lower-case letters, digits and -"
                ));
            }
            if l.window != "main" && l.window != "new" {
                return Err(format!("{what}: its window is main or new"));
            }
            if l.cycle.is_empty() {
                return Err(format!("{what}: an empty cycle"));
            }
            for c in l.setup.iter().chain(&l.cycle).chain(&l.recover) {
                let method = c.method.as_str();
                if !TERMPAPER_METHODS.contains(&method) && !SOAK_METHODS.contains(&method) {
                    return Err(format!(
                        "{what}: no method {method} (Termpaper's, or soak.*)"
                    ));
                }
                // The main window never closes, nor does Termpaper start again, in a soak.
                if matches!(method, "app.quit")
                    || (method == "window.close" && c.params.get("window").is_none())
                {
                    return Err(format!("{what}: {method} would close the main window"));
                }
                if !c.params.is_object() {
                    return Err(format!("{what}: {method}'s params are not an object"));
                }
                if let Some(expect) = &c.expect {
                    regex::Regex::new(&expect.replace("{{", "").replace("}}", ""))
                        .map_err(|e| format!("{what}: {method}'s expect: {e}"))?;
                }
                if let Some(list) = &c.platforms {
                    check_platforms(&format!("{what}: {method}"), list)?;
                }
            }
        }
        Ok(())
    }

    /// The first choice that applies here.
    pub fn choices<'a>(
        list: &'a [Choice],
        platform: &'a Platform,
    ) -> impl Iterator<Item = &'a Choice> + 'a {
        list.iter().filter(move |c| c.applies(platform))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn plan(loops: Value) -> String {
        json!({
            "name": "soak", "title": "Soak",
            "shells": [{ "platforms": ["windows"], "path": "powershell\\.exe$" }],
            "loops": loops,
        })
        .to_string()
    }

    fn main_loop() -> Value {
        json!({ "id": "w1", "title": "W1", "window": "main", "cycle": [{ "method": "soak.workload", "params": { "lines": 10 } }] })
    }

    #[test]
    fn the_repositorys_soak_plan_is_valid() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../soak/soak.json");
        let config = SoakConfig::load(&path).unwrap();
        assert_eq!(config.loops.len(), 3);
        assert_eq!(config.loops[0].window, "main");
        for platform in [
            ("windows", false),
            ("linux", false),
            ("linux", true),
            ("macos", false),
        ] {
            let here = Platform {
                os: platform.0.into(),
                wsl: platform.1,
            };
            assert!(
                SoakConfig::choices(&config.shells, &here).next().is_some(),
                "{platform:?} has no shell"
            );
        }
    }

    #[test]
    fn mistakes_are_named() {
        let cases = [
            (plan(json!([])), "no loops"),
            (
                plan(json!([main_loop(), main_loop()])),
                "only one, runs in the main",
            ),
            (
                plan(
                    json!([{ "id": "w1", "title": "W", "window": "new", "cycle": [{ "method": "soak.wait" }] }]),
                ),
                "only one, runs in the main",
            ),
            (
                plan(
                    json!([main_loop(), { "id": "w1", "title": "W", "window": "new", "cycle": [{ "method": "soak.wait" }] }]),
                ),
                "unique id",
            ),
            (
                plan(
                    json!([main_loop(), { "id": "w2", "title": "W", "window": "side", "cycle": [{ "method": "soak.wait" }] }]),
                ),
                "main or new",
            ),
            (
                plan(
                    json!([main_loop(), { "id": "w2", "title": "W", "window": "new", "cycle": [] }]),
                ),
                "empty cycle",
            ),
            (
                plan(
                    json!([main_loop(), { "id": "w2", "title": "W", "window": "new", "cycle": [{ "method": "harness.restart" }] }]),
                ),
                "no method harness.restart",
            ),
            (
                plan(
                    json!([main_loop(), { "id": "w2", "title": "W", "window": "new", "cycle": [{ "method": "app.quit" }] }]),
                ),
                "close the main window",
            ),
            (
                plan(
                    json!([main_loop(), { "id": "w2", "title": "W", "window": "new", "cycle": [{ "method": "window.close" }] }]),
                ),
                "close the main window",
            ),
            (
                plan(
                    json!([main_loop(), { "id": "w2", "title": "W", "window": "new", "cycle": [{ "method": "pane.text", "expect": "(" }] }]),
                ),
                "expect",
            ),
            (
                plan(
                    json!([main_loop(), { "id": "w2", "title": "W", "window": "new", "cycle": [{ "method": "soak.wait", "platforms": ["beos"] }] }]),
                ),
                "no platform beos",
            ),
            (
                plan(
                    json!([main_loop(), { "id": "w2", "title": "W", "window": "new", "cycle": [{ "method": "soak.wait", "colour": 1 }] }]),
                ),
                "unknown field",
            ),
        ];
        for (text, want) in cases {
            let err = SoakConfig::parse(&text).unwrap_err();
            assert!(err.contains(want), "{err} (wanted {want})");
        }
        assert!(SoakConfig::parse(&plan(json!([main_loop()]))).is_ok());
    }
}
