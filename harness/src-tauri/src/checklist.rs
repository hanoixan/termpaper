//! A check list (harness/checks/<name>.json): the steps of one hand check, in order. A step is either
//! automatable (`auto`: the harness runs its commands, then the user verifies what they did) or manual
//! (`manual`: the user does it, then answers). Either may ask for an answer (a choice or a text) and
//! name the windows to capture once it is done. Commands are Termpaper's JSON-RPC methods
//! (src-tauri/src/dev_harness.rs, src/dev-harness/bridge.ts) or the harness's own (`harness.*`).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::path::Path;

/// The methods Termpaper answers.
pub const TERMPAPER_METHODS: [&str; 142] = [
    "app.info",
    "background.state",
    "background.stats",
    "background.sound",
    "background.compare",
    "background.points",
    "background.screen",
    "background.trace",
    "background.drag",
    "background.render",
    "background.truth",
    "background.match",
    "app.which",
    "app.defaultTerminal",
    "app.startConsole",
    "dialog.answer",
    "window.list",
    "window.capture",
    "window.close",
    "window.move",
    "window.maximizeQuietly",
    "window.menuBar",
    "window.captionPresses",
    "window.under",
    "window.captionClick",
    "window.showQuietly",
    "window.captionPaint",
    "window.crashPage",
    "window.trimMemory",
    "window.jsHeap",
    "app.heap",
    "window.near",
    "log.read",
    "app.quit",
    "ui.state",
    "ui.query",
    "ui.click",
    "ui.scrollTo",
    "ui.waitFor",
    "ui.dblclick",
    "ui.key",
    "ui.type",
    "ui.set",
    "pane.text",
    "pane.send",
    "pane.run",
    "pane.waitFor",
    "pane.edgeHandles",
    "pane.backgroundFill",
    "pane.miniSplitDrag",
    "titlebar.metrics",
    "pane.glyph",
    "pane.headerText",
    "pane.commandHistory",
    "pane.scrollback",
    "pane.find",
    "pane.commandBlocks",
    "pane.blockAction",
    "pane.runRecipe",
    "pane.hints",
    "themes.save",
    "pane.setTheme",
    "recipes.list",
    "recipes.save",
    "ui.textOffset",
    "tab.new",
    "tab.close",
    "tab.select",
    "window.new",
    "settings.get",
    "settings.set",
    "pane.split",
    "pane.close",
    "app.shells",
    "app.shellIcon",
    "renderer.health",
    "pane.key",
    "pane.pointer",
    "pane.wheel",
    "pane.input",
    "pane.rightClick",
    "pane.gear",
    "pane.menuItem",
    "pane.select",
    "pane.drag",
    "ui.select",
    "app.checkClipboard",
    "app.editSelectAll",
    "pane.menuMuted",
    "pane.colors",
    "pane.colorState",
    "pane.record",
    "pane.cells",
    "ui.askPermission",
    "app.permissions",
    "app.clipboardAccess",
    "app.links",
    "pane.link",
    "ui.design",
    "ui.theme",
    "ui.themeOsSwitch",
    "tab.hover",
    "settings.search",
    "settings.toc",
    "pane.cursor",
    "pane.pageContent",
    "pane.placement",
    "ui.keyWalk",
    "keys.capture",
    "keys.press",
    "keys.settingsNav",
    "ui.focusStandIn",
    "ui.fieldMenu",
    "pane.settingsClose",
    "tab.keySelect",
    "tab.drag",
    "ui.hover",
    "ui.appMenu",
    "app.menu",
    "app.menuChoose",
    "ui.systemFullScreen",
    "ui.systemMenuBar",
    "ui.barAccessory",
    "ui.barMarker",
    "window.barCover",
    "window.nativeFullScreen",
    "ui.popupMenu",
    "ui.choosePopup",
    "tab.dropOnWindow",
    "tab.tearOff",
    "pane.dropOnWindow",
    "pane.dragTo",
    "pane.dropPoint",
    "pane.layout",
    "pane.screens",
    "windowSet.place",
    "os.key",
    "os.type",
    "os.mouse",
    "window.minimizeQuietly",
    "app.redirectionGuard",
    "app.opened",
];

/// The harness's own: restart Termpaper (its profile kept), remember the windows' places and find them
/// there again, wait, wait for a window's page, capture now, set, read or restore the system clipboard as
/// a program apart from Termpaper (clipboard.rs), make a folder of files in Termpaper's profile, read
/// Termpaper's CPU, and play a beat through the system's output or stop it (sound.rs).
pub const HARNESS_METHODS: [&str; 14] = [
    "harness.restart",
    "harness.rememberWindows",
    "harness.windowsAsRemembered",
    "harness.wait",
    "harness.waitReady",
    "harness.shot",
    "harness.clipboardSet",
    "harness.clipboardGet",
    "harness.clipboardRestore",
    "harness.systemClipboard",
    "harness.files",
    "harness.cpu",
    "harness.playSound",
    "harness.stopSound",
];

/// The platforms a step may be kept to: an OS, or WSL (Linux under WSLg). "-wsl" in a list keeps it off WSL
/// (where "linux" would take it).
pub const PLATFORMS: [&str; 4] = ["windows", "linux", "macos", "wsl"];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CheckList {
    pub name: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    /// Termpaper's environment in this list's run, added to the harness's own (a scene's overrides, as
    /// a low page-recycling threshold).
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub env: std::collections::BTreeMap<String, String>,
    /// The list sets and reads the system clipboard (harness.clipboard*, harness.systemClipboard): allowed
    /// only with this, and only under --auto-only, where no one is at the desktop to be copying.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub system_clipboard: bool,
    /// The source paths the list covers, as globs from the repository's root (`*` within a segment, `**`
    /// across them): a change to one makes its stable steps active again (regression.rs).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub watches: Vec<String>,
    /// The shared paths it depends on, by name (regression.rs SHARED): a change to one does too.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub depends_on: Vec<String>,
    pub steps: Vec<Step>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Auto,
    Manual,
}

impl Kind {
    /// Its name, as a check list writes it.
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Auto => "auto",
            Kind::Manual => "manual",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Step {
    pub id: String,
    pub title: String,
    /// What the step does, or what the user is to do.
    pub text: String,
    pub kind: Kind,
    /// An auto step's commands, in order; a manual step's, run before it is asked: `require` ones (whether
    /// it applies here) and checks (one that fails fails the step, unasked).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub run: Vec<Command>,
    /// What the user checks once an auto step has run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verify: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<Answer>,
    /// The windows captured once the step is done (an auto step's run, a manual step's answer).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shots: Option<Shots>,
    /// What else is logged once the step is done.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub record: Vec<Record>,
    /// Only on these platforms (all by default).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platforms: Option<Vec<String>>,
    /// Only in the release tests: skipped unless the harness is started with --release.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub release: bool,
    /// The step takes the focus from the user's desktop (macOS's real full screen, say): run only with
    /// --allow-focus, and otherwise neither passed nor failed ("takes the focus").
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub takes_focus: bool,
    /// Why the step must run and pass on every platform: it may not be kept to some platforms, to the release
    /// tests, or be made "not here" by a `require` command (`validate`), and if it ever ends not here it fails
    /// (runner.rs). What the check stands for rests on it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required: Option<String>,
    /// The source paths this step covers, in place of its list's `watches` (regression.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub watches: Option<Vec<String>>,
    /// Runs every run, however long it has passed (regression.rs).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub always: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Command {
    pub method: String,
    #[serde(default = "empty_object")]
    pub params: Value,
    /// A regular expression the result must match (its text: `text`, `match`, a string result, or the
    /// result as JSON), else the step's automatic check fails.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expect: Option<String>,
    /// How long the harness waits for the response (30 s by default; more for pane.waitFor's own wait).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
    /// Only on these platforms (all by default).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platforms: Option<Vec<String>>,
    /// A failure does not stop the step's later commands.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub optional: bool,
    /// What the step needs here (a program, say: `app.which`): its failure means the step does not
    /// apply on this machine. The step stops there and is skipped ("not here"), never failed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub require: bool,
    /// What its failure means, said with it (its expect unmatched, or an error): the step's failure
    /// reads as this, then what failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

fn empty_object() -> Value {
    Value::Object(Default::default())
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum Answer {
    Choice {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        prompt: Option<String>,
        options: Vec<String>,
    },
    Text {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        prompt: Option<String>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        multiline: bool,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Shots {
    /// "main", "all", or a list of window labels.
    #[serde(default = "main_window")]
    pub windows: ShotWindows,
    /// An auto step is captured before its commands too.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub before: bool,
}

fn main_window() -> ShotWindows {
    ShotWindows::One("main".into())
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ShotWindows {
    /// "all" or one label.
    One(String),
    Some(Vec<String>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Record {
    /// Every pane's text, in every window.
    Panes,
    /// The windows (window.list) and each one's tabs and panes (ui.state).
    State,
}

impl Step {
    pub fn applies(&self, platform: &Platform) -> bool {
        platform.is_in(self.platforms.as_deref())
    }

    /// Whether the step runs in this run: on its platforms, a release step only in a `--release` run, and a
    /// step that takes the focus only in an `--allow-focus` one.
    pub fn here(&self, platform: &Platform, release: bool, allow_focus: bool) -> bool {
        self.applies(platform) && (release || !self.release) && (allow_focus || !self.takes_focus)
    }

    /// Whether the step would run here but takes the focus, and the run does not allow it.
    pub fn focus_held(&self, platform: &Platform, release: bool, allow_focus: bool) -> bool {
        self.here(platform, release, true) && !self.here(platform, release, allow_focus)
    }
}

impl Command {
    pub fn applies(&self, platform: &Platform) -> bool {
        platform.is_in(self.platforms.as_deref())
    }
}

/// Where the run is: the OS, and whether it is Linux under WSL.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Platform {
    pub os: String,
    pub wsl: bool,
}

impl Platform {
    pub fn here() -> Platform {
        Platform {
            os: std::env::consts::OS.to_string(),
            wsl: cfg!(target_os = "linux")
                && (std::env::var_os("WSL_DISTRO_NAME").is_some()
                    || Path::new("/mnt/wslg").exists()),
        }
    }

    /// Whether a `platforms` list (none: every platform) takes this platform.
    pub fn is_in(&self, only: Option<&[String]>) -> bool {
        only.is_none_or(|list| {
            !(self.wsl && list.iter().any(|p| p == "-wsl"))
                && list
                    .iter()
                    .any(|p| *p == self.os || (self.wsl && p == "wsl"))
        })
    }
}

fn valid_id(id: &str) -> bool {
    let mut chars = id.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && id.len() <= 48
}

fn check_platforms(what: &str, list: &Option<Vec<String>>) -> Result<(), String> {
    match list {
        Some(list) if list.is_empty() => Err(format!("{what}: platforms is empty")),
        Some(list) => match list
            .iter()
            .find(|p| !PLATFORMS.contains(&p.as_str()) && p.as_str() != "-wsl")
        {
            Some(p) => Err(format!("{what}: no platform {p} (one of {PLATFORMS:?})")),
            None => Ok(()),
        },
        None => Ok(()),
    }
}

fn check_watches(what: &str, globs: &[String]) -> Result<(), String> {
    match globs
        .iter()
        .find(|g| g.trim().is_empty() || g.contains('\\') || g.starts_with('/') || g.contains(".."))
    {
        Some(g) => Err(format!(
            "{what}: {g:?} is not a path from the repository's root, with forward slashes"
        )),
        None => Ok(()),
    }
}

impl CheckList {
    /// Reads and checks a check list.
    pub fn load(path: &Path) -> Result<CheckList, String> {
        let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
        CheckList::parse(&text).map_err(|e| format!("{}: {e}", path.display()))
    }

    pub fn parse(text: &str) -> Result<CheckList, String> {
        let list: CheckList = serde_json::from_str(text).map_err(|e| e.to_string())?;
        list.validate()?;
        Ok(list)
    }

    /// What JSON cannot say: unique ids, known methods and platforms, and each kind's parts.
    pub fn validate(&self) -> Result<(), String> {
        if !valid_id(&self.name) {
            return Err(format!(
                "name {:?}: lower-case letters, digits and -",
                self.name
            ));
        }
        if self.steps.is_empty() {
            return Err("no steps".into());
        }
        check_watches("watches", &self.watches)?;
        for name in &self.depends_on {
            if !crate::regression::SHARED.iter().any(|g| g.name == name) {
                let names: Vec<&str> = crate::regression::SHARED.iter().map(|g| g.name).collect();
                return Err(format!(
                    "dependsOn: no shared paths {name} (one of {names:?})"
                ));
            }
        }
        let mut seen = HashSet::new();
        // A {{name}} in an expect, filled in when the step runs.
        let names = regex::Regex::new(r"\{\{[A-Za-z]+\}\}").map_err(|e| e.to_string())?;
        for step in &self.steps {
            let what = format!("step {}", step.id);
            if !valid_id(&step.id) {
                return Err(format!("{what}: an id is lower-case letters, digits and -"));
            }
            if !seen.insert(step.id.as_str()) {
                return Err(format!("{what}: a second step with this id"));
            }
            if step.title.trim().is_empty() || step.text.trim().is_empty() {
                return Err(format!("{what}: no title or no text"));
            }
            match step.kind {
                Kind::Auto if step.run.is_empty() => {
                    return Err(format!("{what}: an auto step runs at least one command"))
                }
                _ => {}
            }
            if step.kind == Kind::Manual && step.shots.as_ref().is_some_and(|s| s.before) {
                return Err(format!("{what}: only an auto step is captured before"));
            }
            if let Some(Answer::Choice { options, .. }) = &step.answer {
                if options.len() < 2 || options.iter().any(|o| o.trim().is_empty()) {
                    return Err(format!(
                        "{what}: a choice has at least two options, none empty"
                    ));
                }
            }
            if let Some(Shots {
                windows: ShotWindows::Some(labels),
                ..
            }) = &step.shots
            {
                if labels.is_empty() {
                    return Err(format!("{what}: shots names no window"));
                }
            }
            check_platforms(&what, &step.platforms)?;
            if let Some(watches) = &step.watches {
                if watches.is_empty() {
                    return Err(format!("{what}: watches names no path"));
                }
                check_watches(&what, watches)?;
            }
            if let Some(why) = &step.required {
                if why.trim().is_empty() {
                    return Err(format!("{what}: required says why"));
                }
                if step.kind != Kind::Auto
                    || step.platforms.is_some()
                    || step.release
                    || step.takes_focus
                    || step.run.iter().any(|c| c.require)
                {
                    return Err(format!(
                        "{what}: a required step is an auto one run everywhere: no platforms, no release, no takesFocus, no require"
                    ));
                }
            }
            for command in &step.run {
                let method = command.method.as_str();
                if !TERMPAPER_METHODS.contains(&method) && !HARNESS_METHODS.contains(&method) {
                    return Err(format!("{what}: no method {method}"));
                }
                if !command.params.is_object() {
                    return Err(format!("{what}: {method}'s params are not an object"));
                }
                if let Some(expect) = &command.expect {
                    // Checked with each {{name}} as a plain word, as it is once filled in.
                    let filled = names.replace_all(expect, "x");
                    regex::Regex::new(&filled)
                        .map_err(|e| format!("{what}: {method}'s expect: {e}"))?;
                }
                check_platforms(&format!("{what}: {method}"), &command.platforms)?;
            }
        }
        Ok(())
    }

    /// The manual steps, in order (--list-manual).
    pub fn manual_steps(&self) -> impl Iterator<Item = &Step> {
        self.steps.iter().filter(|s| s.kind == Kind::Manual)
    }

    /// The manual steps a `--manual` filter names, each once and in the order given: every id one of
    /// this list's manual steps, or the error names them all.
    pub fn manual_filter(&self, ids: &[String]) -> Result<Vec<String>, String> {
        let mut named: Vec<String> = Vec::new();
        for id in ids {
            if !self.manual_steps().any(|s| s.id == *id) {
                let all: Vec<&str> = self.manual_steps().map(|s| s.id.as_str()).collect();
                return Err(format!(
                    "--manual {id:?}: {} has no manual step by that id; {}",
                    self.name,
                    if all.is_empty() {
                        "it has no manual steps".to_string()
                    } else {
                        format!("its manual steps: {}", all.join(", "))
                    }
                ));
            }
            if !named.contains(id) {
                named.push(id.clone());
            }
        }
        if named.is_empty() {
            return Err("--manual names no step".into());
        }
        Ok(named)
    }
}

/// `value` with `{{name}}` in each of its strings replaced by `vars`' value for it (others are left).
pub fn interpolate(value: &Value, vars: &[(&str, String)]) -> Value {
    match value {
        Value::String(s) => Value::String(interpolate_text(s, vars)),
        Value::Array(items) => Value::Array(items.iter().map(|v| interpolate(v, vars)).collect()),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, v)| (k.clone(), interpolate(v, vars)))
                .collect(),
        ),
        other => other.clone(),
    }
}

pub fn interpolate_text(text: &str, vars: &[(&str, String)]) -> String {
    vars.iter().fold(text.to_string(), |s, (name, value)| {
        s.replace(&format!("{{{{{name}}}}}"), value)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn list(steps: Value) -> String {
        json!({ "name": "smoke", "title": "Smoke", "steps": steps }).to_string()
    }

    fn auto(id: &str) -> Value {
        json!({ "id": id, "title": "T", "text": "x", "kind": "auto", "run": [{ "method": "app.info" }] })
    }

    #[test]
    fn a_check_list_reads_with_its_defaults() {
        let parsed = CheckList::parse(&list(json!([
            auto("connected"),
            { "id": "look", "title": "Look", "text": "Look at it", "kind": "manual",
              "answer": { "type": "choice", "options": ["Right", "Wrong"] }, "shots": {} },
        ])))
        .unwrap();
        assert_eq!(parsed.steps[0].kind, Kind::Auto);
        assert_eq!(parsed.steps[0].run[0].params, json!({}));
        assert_eq!(parsed.steps[1].kind, Kind::Manual);
        assert_eq!(
            parsed.steps[1].shots,
            Some(Shots {
                windows: ShotWindows::One("main".into()),
                before: false
            })
        );
        assert!(matches!(
            parsed.steps[1].answer,
            Some(Answer::Choice { .. })
        ));
    }

    #[test]
    fn the_repositorys_check_lists_are_valid() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../checks");
        let mut read = 0;
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            if name.ends_with(".json") && !name.ends_with(".fake.json") {
                let list = CheckList::load(&path).unwrap();
                assert_eq!(format!("{}.json", list.name), name);
                read += 1;
            }
        }
        assert!(read >= 1);
    }

    #[test]
    fn mistakes_are_named() {
        let cases = [
            (list(json!([])), "no steps"),
            (list(json!([auto("a"), auto("a")])), "a second step"),
            (list(json!([auto("Bad Id")])), "an id is"),
            (
                list(json!([{ "id": "a", "title": "T", "text": "x", "kind": "auto" }])),
                "at least one command",
            ),
            (
                list(
                    json!([{ "id": "a", "title": "T", "text": "x", "kind": "auto",
                              "run": [{ "method": "pane.typo" }] }]),
                ),
                "no method pane.typo",
            ),
            (
                list(
                    json!([{ "id": "a", "title": "T", "text": "x", "kind": "auto",
                              "run": [{ "method": "pane.text", "expect": "(" }] }]),
                ),
                "expect",
            ),
            (
                list(
                    json!([{ "id": "a", "title": "T", "text": "x", "kind": "manual",
                              "answer": { "type": "choice", "options": ["only"] } }]),
                ),
                "at least two options",
            ),
            (
                list(
                    json!([{ "id": "a", "title": "T", "text": "x", "kind": "manual",
                              "platforms": ["beos"] }]),
                ),
                "no platform beos",
            ),
            (
                list(
                    json!([{ "id": "a", "title": "T", "text": "x", "kind": "manual",
                              "shots": { "before": true } }]),
                ),
                "only an auto step",
            ),
            (
                list(
                    json!([{ "id": "a", "title": "T", "text": "x", "kind": "manual", "color": 1 }]),
                ),
                "unknown field",
            ),
            (
                json!({ "name": "smoke", "title": "S", "dependsOn": ["nowhere"], "steps": [auto("a")] })
                    .to_string(),
                "no shared paths nowhere",
            ),
            (
                json!({ "name": "smoke", "title": "S", "watches": ["src\\a.ts"], "steps": [auto("a")] })
                    .to_string(),
                "not a path from the repository's root",
            ),
        ];
        for (text, want) in cases {
            let err = CheckList::parse(&text).unwrap_err();
            assert!(err.contains(want), "{err} (wanted {want})");
        }
    }

    #[test]
    fn a_release_step_runs_only_in_a_release_run() {
        let list: CheckList = serde_json::from_value(json!({
            "name": "r", "title": "R",
            "steps": [
                { "id": "always", "title": "A", "text": "a", "kind": "manual" },
                { "id": "release", "title": "B", "text": "b", "kind": "manual", "release": true }
            ]
        }))
        .unwrap();
        let here = Platform {
            os: "windows".into(),
            wsl: false,
        };
        let runs = |release: bool| {
            list.steps
                .iter()
                .map(|s| s.here(&here, release, false))
                .collect::<Vec<_>>()
        };
        assert_eq!(runs(false), [true, false]);
        assert_eq!(runs(true), [true, true]);
    }

    #[test]
    fn a_step_that_takes_the_focus_runs_only_when_allowed() {
        let run = json!([{ "method": "ui.state" }]);
        let list = CheckList::parse(
            &json!({
                "name": "f", "title": "F",
                "steps": [
                    { "id": "plain", "title": "A", "text": "a", "kind": "auto", "run": run },
                    { "id": "focus", "title": "B", "text": "b", "kind": "auto", "takesFocus": true, "run": run },
                    { "id": "mac", "title": "C", "text": "c", "kind": "auto", "takesFocus": true, "platforms": ["macos"], "run": run }
                ]
            })
            .to_string(),
        )
        .unwrap();
        assert!(list.steps[1].takes_focus && !list.steps[0].takes_focus);
        let here = Platform {
            os: "windows".into(),
            wsl: false,
        };
        let runs = |allow: bool| {
            list.steps
                .iter()
                .map(|s| s.here(&here, false, allow))
                .collect::<Vec<_>>()
        };
        assert_eq!(runs(false), [true, false, false]);
        assert_eq!(runs(true), [true, true, false]);
        // Held back only where it would run: not on another platform's step.
        let held: Vec<bool> = list
            .steps
            .iter()
            .map(|s| s.focus_held(&here, false, false))
            .collect();
        assert_eq!(held, [false, true, false]);
        assert!(!list.steps[1].focus_held(&here, false, true));
        // A required step runs everywhere, so it may not take the focus.
        let err = CheckList::parse(
            &json!({
                "name": "f", "title": "F",
                "steps": [{ "id": "r", "title": "R", "text": "r", "kind": "auto", "required": "why", "takesFocus": true, "run": run }]
            })
            .to_string(),
        )
        .unwrap_err();
        assert!(err.contains("no takesFocus"), "{err}");
    }

    #[test]
    fn a_step_is_kept_to_its_platforms() {
        let windows = Platform {
            os: "windows".into(),
            wsl: false,
        };
        let wsl = Platform {
            os: "linux".into(),
            wsl: true,
        };
        let linux = Platform {
            os: "linux".into(),
            wsl: false,
        };
        assert!(windows.is_in(None));
        let only_wsl = Some(vec!["wsl".to_string()]);
        assert!(wsl.is_in(only_wsl.as_deref()));
        assert!(!linux.is_in(only_wsl.as_deref()));
        let only_linux = Some(vec!["linux".to_string()]);
        assert!(wsl.is_in(only_linux.as_deref()));
        assert!(!windows.is_in(only_linux.as_deref()));
        let not_wsl = Some(vec!["linux".to_string(), "-wsl".to_string()]);
        assert!(linux.is_in(not_wsl.as_deref()));
        assert!(!wsl.is_in(not_wsl.as_deref()));
    }

    #[test]
    fn names_in_braces_are_replaced_in_every_string() {
        let vars = [("run", "R7".to_string()), ("window", "w2".to_string())];
        assert_eq!(
            interpolate(
                &json!({ "command": "echo smoke-{{run}}", "list": ["{{window}}", 3], "keep": "{{other}}" }),
                &vars
            ),
            json!({ "command": "echo smoke-R7", "list": ["w2", 3], "keep": "{{other}}" })
        );
    }

    #[test]
    fn a_manual_filter_names_only_manual_steps() {
        let check = CheckList::parse(&list(json!([
            auto("connected"),
            { "id": "look", "title": "Look", "text": "x", "kind": "manual" },
            { "id": "cursor-look", "title": "Cursor", "text": "x", "kind": "manual" },
        ])))
        .unwrap();
        let ids = |ids: &[&str]| ids.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(
            check
                .manual_steps()
                .map(|s| s.id.as_str())
                .collect::<Vec<_>>(),
            ["look", "cursor-look"]
        );
        assert_eq!(
            check
                .manual_filter(&ids(&["cursor-look", "look", "cursor-look"]))
                .unwrap(),
            ids(&["cursor-look", "look"])
        );
        for wrong in ["typo", "connected", ""] {
            let err = check.manual_filter(&ids(&[wrong])).unwrap_err();
            assert!(
                err.contains(&format!("{wrong:?}"))
                    && err.ends_with("its manual steps: look, cursor-look"),
                "{err}"
            );
        }
        assert!(check.manual_filter(&[]).is_err());
        let none = CheckList::parse(&list(json!([auto("connected")]))).unwrap();
        assert!(none
            .manual_filter(&ids(&["look"]))
            .unwrap_err()
            .ends_with("it has no manual steps"));
    }

    #[test]
    fn a_required_step_runs_everywhere_and_says_why() {
        let list = |step: serde_json::Value| {
            let check: CheckList = serde_json::from_value(json!({
                "name": "r", "title": "R", "description": "d", "steps": [step]
            }))
            .unwrap();
            check.validate()
        };
        let base = json!({ "id": "a", "title": "A", "text": "x", "kind": "auto",
            "run": [{ "method": "app.info" }], "required": "the guarantee rests on it" });
        assert!(list(base.clone()).is_ok());
        for (key, value) in [
            ("required", json!(" ")),
            ("platforms", json!(["windows"])),
            ("release", json!(true)),
            (
                "run",
                json!([{ "method": "app.which", "params": { "program": "x" }, "require": true }]),
            ),
            ("kind", json!("manual")),
        ] {
            let mut step = base.clone();
            step[key] = value;
            assert!(list(step).is_err(), "{key}");
        }
    }
}
