//! The soak's protocol programs (reference/designs/soak-test.md): every example and canvas check with the
//! Python client (soak.json `programs`), run one at a time by the loops' `soak.program` steps, in turn, so
//! that over the run each window runs all of them. A run passes when the program exits with its code
//! (0, unless it says otherwise), its expected text shows after its start, and, where it should, it made a
//! page of its own (the window's `pagesMade` went up).
//!
//! The client is installed in a venv the soak owns, one a platform (harness/soak/.venv-<platform>: Windows
//! and WSL run from one checkout at once, and each venv's layout is its own), made at the setup with the
//! platform's first Python of 3.10 or later (the client's least), without pip: a `.pth` file puts
//! clients/python/src on its path, so nothing is
//! fetched). harness/soak/program.py runs each program with that venv's Python and says its exit code;
//! it also writes the picture viewer shows. The video (harness/soak/media/clip.webm) is in the repository.

use crate::checklist::Platform;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

/// One program, as the plan has it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ProgramPlan {
    pub id: String,
    /// The script, from the repository's root (examples/... ).
    pub script: String,
    /// Its arguments: {{picture}} is the generated picture, {{clip}} the video, {{files}} the run's folder.
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platforms: Option<Vec<String>>,
    /// How long it runs before `quit` is sent (it may end before).
    pub run_ms: u64,
    /// Keys for it, each sent this long after its start.
    #[serde(default)]
    pub keys: Vec<ProgramKey>,
    /// What ends it after `run_ms` (Ctrl+C by default); none: it ends by itself.
    #[serde(default = "ctrl_c")]
    pub quit: Option<String>,
    /// A regular expression its output after its start must match.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expect: Option<String>,
    /// It must make a page (a canvas page or line feed content) of its own.
    #[serde(default)]
    pub page: bool,
    /// Its exit code.
    #[serde(default)]
    pub exit: i32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ProgramKey {
    pub after_ms: u64,
    pub text: String,
}

fn ctrl_c() -> Option<String> {
    Some("\u{3}".into())
}

impl ProgramPlan {
    pub fn applies(&self, platform: &Platform) -> bool {
        self.platforms.as_ref().is_none_or(|list| {
            list.iter()
                .any(|p| *p == platform.os || (platform.wsl && p == "wsl"))
        })
    }

    /// What is wrong with it, if anything.
    pub fn check(&self) -> Result<(), String> {
        let what = format!("program {}", self.id);
        let id_ok = !self.id.is_empty()
            && self.id.len() <= 24
            && self
                .id
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
        if !id_ok {
            return Err(format!("{what}: an id of lower-case letters, digits and -"));
        }
        let script = Path::new(&self.script);
        if script.is_absolute()
            || script
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
            || !self.script.ends_with(".py")
        {
            return Err(format!(
                "{what}: its script is a .py file under the repository"
            ));
        }
        if self.expect.is_none() && !self.page {
            return Err(format!(
                "{what}: nothing to check (give an expect, or page)"
            ));
        }
        if let Some(expect) = &self.expect {
            regex::Regex::new(expect).map_err(|e| format!("{what}: expect: {e}"))?;
        }
        if self.keys.iter().any(|k| k.after_ms > self.run_ms) {
            return Err(format!("{what}: a key after its run_ms"));
        }
        Ok(())
    }
}

/// The plan's programs that run here.
pub fn here<'a>(list: &'a [ProgramPlan], platform: &Platform) -> Vec<&'a ProgramPlan> {
    list.iter().filter(|p| p.applies(platform)).collect()
}

/// Where the program's files are: the run's folder, the picture and the video.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Media {
    pub files: PathBuf,
    pub picture: PathBuf,
    pub clip: PathBuf,
}

/// Its arguments, with the run's files in them.
pub fn arguments(plan: &ProgramPlan, media: &Media) -> Vec<String> {
    plan.args
        .iter()
        .map(|a| {
            a.replace("{{picture}}", &media.picture.to_string_lossy())
                .replace("{{clip}}", &media.clip.to_string_lossy())
                .replace("{{files}}", &media.files.to_string_lossy())
        })
        .collect()
}

/// A word as the shell reads it back: PowerShell's single quotes double a quote; a POSIX shell's end, add an
/// escaped one, and start again.
pub fn quote(word: &str, powershell: bool) -> String {
    if powershell {
        format!("'{}'", word.replace('\'', "''"))
    } else {
        format!("'{}'", word.replace('\'', r"'\''"))
    }
}

/// The command line that runs `script` through the runner with the venv's Python.
pub fn command_line(
    powershell: bool,
    python: &Path,
    runner: &Path,
    tag: &str,
    script: &Path,
    args: &[String],
) -> String {
    let mut words = vec![
        quote(&python.to_string_lossy(), powershell),
        quote(&runner.to_string_lossy(), powershell),
        quote(tag, powershell),
        quote(&script.to_string_lossy(), powershell),
    ];
    words.extend(args.iter().map(|a| quote(a, powershell)));
    let line = words.join(" ");
    if powershell {
        format!("& {line}")
    } else {
        line
    }
}

/// Where harness/soak/program.py writes the stacks of a program that runs on past its 40 s (`stacks_path`
/// there): this machine's temporary folder, the pane's shell's too.
pub fn stacks_path(tag: &str) -> std::path::PathBuf {
    std::env::temp_dir()
        .join("termpaper-soak-stacks")
        .join(format!("{tag}.txt"))
}

/// The last stack dump in `text` (faulthandler writes one every 40 s), at most `max` bytes of it.
pub fn last_stacks(text: &str, max: usize) -> String {
    let from = text.rfind("Timeout (").unwrap_or(0);
    let last = text[from..].trim();
    let mut end = last.len().min(max);
    while !last.is_char_boundary(end) {
        end -= 1;
    }
    last[..end].to_string()
}

/// The shell reads PowerShell's quoting.
pub fn is_powershell(shell: &str) -> bool {
    let name = shell
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(shell)
        .to_lowercase();
    name.starts_with("powershell") || name.starts_with("pwsh")
}

/// The runner's lines in a pane's text: what follows the program's start, and its exit code when it has
/// ended. None when the start is not there.
pub fn after_start<'a>(text: &'a str, tag: &str) -> Option<&'a str> {
    let marker = format!("soak-program-{tag} start");
    text.rfind(&marker).map(|i| &text[i + marker.len()..])
}

pub fn exit_code(text: &str, tag: &str) -> Option<i32> {
    let after = after_start(text, tag)?;
    let marker = format!("soak-program-{tag} exit=");
    let i = after.rfind(&marker)? + marker.len();
    let digits: String = after[i..]
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '-')
        .collect();
    digits.parse().ok()
}

/// What is typed on a prompt's row, if anything: the row is the screen's last with text, and a prompt
/// (PowerShell's `PS C:\path>`, a POSIX shell's ending in `$ ` or `# `) followed by text is input the shell
/// holds. None for a row that is not a prompt, or a prompt with nothing after it.
pub fn typed_after_prompt(row: &str, powershell: bool) -> Option<String> {
    let row = row.trim_end();
    let after = if powershell {
        row.strip_prefix("PS ")?.split_once('>')?.1
    } else {
        let i = row.find("$ ").or_else(|| row.find("# "))?;
        &row[i + 2..]
    };
    let typed = after.trim();
    (!typed.is_empty()).then(|| typed.to_string())
}

/// Exits 0 on Python 3.10 or later, the client's least (clients/python/pyproject.toml).
const MIN_PYTHON: &str = "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)";

/// The platform's venv's folder name, in harness/soak.
pub fn venv_name(platform: &str) -> String {
    let safe: String = platform
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect();
    format!(".venv-{safe}")
}

/// The venv's Python.
pub fn venv_python(venv: &Path, windows: bool) -> PathBuf {
    if windows {
        venv.join("Scripts").join("python.exe")
    } else {
        venv.join("bin").join("python")
    }
}

fn run(cmd: &mut Command) -> Result<String, String> {
    let out = cmd.output().map_err(|e| format!("{cmd:?}: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "{cmd:?}: {}{}",
            out.status,
            String::from_utf8_lossy(&out.stderr)
                .trim()
                .chars()
                .take(300)
                .collect::<String>()
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// The venv with the client (made with the first of `bases` that works, unless it is there and imports
/// the client), and the picture in `files`: the venv's Python and the media.
pub fn prepare(
    soak_dir: &Path,
    files: &Path,
    bases: &[String],
    windows: bool,
    platform: &str,
) -> Result<(PathBuf, Media), String> {
    let repo = soak_dir
        .parent()
        .and_then(Path::parent)
        .ok_or("the soak folder is not harness/soak in a repository")?;
    let client = repo.join("clients").join("python").join("src");
    if !client.join("termpaper").is_dir() {
        return Err(format!("no Python client at {}", client.display()));
    }
    let venv = soak_dir.join(venv_name(platform));
    let python = venv_python(&venv, windows);
    let imports = |python: &Path| {
        run(crate::spawn::helper(python)
            .args(["-c", "import termpaper; print(termpaper.__file__)"]))
    };
    if !python.is_file() || imports(&python).is_err() {
        let mut why = Vec::new();
        let made = bases.iter().any(|base| {
            // The client needs 3.10 (`int | None`): the Mac's own python3 is 3.9.
            if let Err(e) = run(crate::spawn::helper(base).args(["-c", MIN_PYTHON])) {
                why.push(format!("{base}: not Python 3.10 or later ({e})"));
                return false;
            }
            match run(crate::spawn::helper(base)
                .args(["-m", "venv", "--without-pip", "--clear"])
                .arg(&venv))
            {
                Ok(_) => true,
                Err(e) => {
                    why.push(e);
                    false
                }
            }
        });
        if !made {
            return Err(format!("no venv made: {}", why.join("; ")));
        }
        let site = run(crate::spawn::helper(&python).args([
            "-c",
            "import sysconfig; print(sysconfig.get_paths()['purelib'])",
        ]))?;
        std::fs::create_dir_all(&site).map_err(|e| format!("{site}: {e}"))?;
        let pth = Path::new(&site).join("termpaper-client.pth");
        std::fs::write(&pth, format!("{}\n", client.display()))
            .map_err(|e| format!("{}: {e}", pth.display()))?;
        imports(&python).map_err(|e| format!("the venv does not import the client: {e}"))?;
    }
    let picture = run(crate::spawn::helper(&python)
        .arg(soak_dir.join("program.py"))
        .arg("--media")
        .arg(files))?;
    let clip = soak_dir.join("media").join("clip.webm");
    if !clip.is_file() {
        return Err(format!("no video at {}", clip.display()));
    }
    Ok((
        python,
        Media {
            files: files.to_path_buf(),
            picture: PathBuf::from(picture),
            clip,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_stack_dump_is_read_whole_up_to_its_limit() {
        let text = "Timeout (0:00:40)!\nThread 1:\n  File \"a.py\", line 1\nTimeout (0:01:20)!\nThread 1:\n  File \"b.py\", line 2\n";
        assert_eq!(
            last_stacks(text, 4000),
            "Timeout (0:01:20)!\nThread 1:\n  File \"b.py\", line 2"
        );
        assert_eq!(last_stacks(text, 7), "Timeout");
        assert_eq!(last_stacks("", 10), "");
    }

    fn plan(id: &str) -> ProgramPlan {
        serde_json::from_value(serde_json::json!({
            "id": id, "script": "examples/viewer.py", "args": ["--mode", "text", "{{picture}}"],
            "runMs": 3000, "expect": "picture\\.png", "page": true
        }))
        .unwrap()
    }

    #[test]
    fn a_plan_reads_with_ctrl_c_to_quit_and_exit_0() {
        let p = plan("viewer-text");
        assert_eq!(p.quit.as_deref(), Some("\u{3}"));
        assert_eq!(p.exit, 0);
        assert!(p.check().is_ok());
        let ends: ProgramPlan = serde_json::from_value(serde_json::json!({
            "id": "banner", "script": "examples/banner.py", "runMs": 3000, "quit": null, "page": true
        }))
        .unwrap();
        assert_eq!(ends.quit, None);
    }

    #[test]
    fn a_plan_that_checks_nothing_or_reaches_out_is_refused() {
        let mut p = plan("x");
        p.expect = None;
        p.page = false;
        assert!(p.check().unwrap_err().contains("nothing to check"));
        let mut p = plan("x");
        p.script = "../outside.py".into();
        assert!(p.check().is_err());
        let mut p = plan("X Y");
        p.id = "X Y".into();
        assert!(p.check().is_err());
        let mut p = plan("x");
        p.keys = vec![ProgramKey {
            after_ms: 9000,
            text: "q".into(),
        }];
        assert!(p.check().unwrap_err().contains("run_ms"));
        let mut p = plan("x");
        p.expect = Some("(".into());
        assert!(p.check().is_err());
    }

    #[test]
    fn its_arguments_name_the_runs_files() {
        let media = Media {
            files: PathBuf::from("/tmp/files"),
            picture: PathBuf::from("/tmp/files/picture.png"),
            clip: PathBuf::from("/repo/harness/soak/media/clip.webm"),
        };
        assert_eq!(
            arguments(&plan("v"), &media),
            vec!["--mode", "text", "/tmp/files/picture.png"]
        );
    }

    #[test]
    fn the_command_line_is_quoted_for_the_shell() {
        let args = vec!["it's".to_string(), "a b".to_string()];
        let ps = command_line(
            true,
            Path::new(r"C:\r\.venv\Scripts\python.exe"),
            Path::new(r"C:\r\program.py"),
            "w1-c3-viewer",
            Path::new(r"C:\r\examples\viewer.py"),
            &args,
        );
        assert_eq!(
            ps,
            r"& 'C:\r\.venv\Scripts\python.exe' 'C:\r\program.py' 'w1-c3-viewer' 'C:\r\examples\viewer.py' 'it''s' 'a b'"
        );
        let sh = command_line(
            false,
            Path::new("/r/.venv/bin/python"),
            Path::new("/r/program.py"),
            "t",
            Path::new("/r/examples/viewer.py"),
            &args,
        );
        assert_eq!(
            sh,
            r"'/r/.venv/bin/python' '/r/program.py' 't' '/r/examples/viewer.py' 'it'\''s' 'a b'"
        );
        assert!(is_powershell(
            r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
        ));
        assert!(is_powershell("/usr/local/bin/pwsh"));
        assert!(!is_powershell("/bin/bash"));
    }

    #[test]
    fn the_runners_lines_give_the_exit_after_this_runs_start() {
        let text = "soak-program-a start\nold\nsoak-program-a exit=0\nsoak-program-a start\nEXPECT: x\nsoak-program-a exit=130\n$ ";
        assert_eq!(exit_code(text, "a"), Some(130));
        assert_eq!(
            after_start(text, "a").unwrap().trim_start(),
            "EXPECT: x\nsoak-program-a exit=130\n$ "
        );
        assert_eq!(exit_code("soak-program-a start\nrunning", "a"), None);
        assert_eq!(exit_code("nothing", "a"), None);
        assert_eq!(
            exit_code("soak-program-b start\nsoak-program-b exit=-1", "b"),
            Some(-1)
        );
    }

    #[test]
    fn input_left_on_the_prompt_is_found() {
        assert_eq!(
            typed_after_prompt("PS C:\\Users\\Sean> cs=y", true).as_deref(),
            Some("cs=y")
        );
        assert_eq!(typed_after_prompt("PS C:\\Users\\Sean>", true), None);
        assert_eq!(typed_after_prompt("PS C:\\Users\\Sean> ", true), None);
        assert_eq!(typed_after_prompt("soak-program-a exit=0", true), None);
        assert_eq!(
            typed_after_prompt("sean@perfbox:~$ 1;2c", false).as_deref(),
            Some("1;2c")
        );
        assert_eq!(typed_after_prompt("sean@perfbox:~$", false), None);
        assert_eq!(typed_after_prompt("bash-3.2$ ", false), None);
    }

    #[test]
    fn programs_kept_to_platforms_run_only_there() {
        let mut p = plan("x");
        p.platforms = Some(vec!["windows".into()]);
        let list = vec![p, plan("y")];
        let win = Platform {
            os: "windows".into(),
            wsl: false,
        };
        let mac = Platform {
            os: "macos".into(),
            wsl: false,
        };
        assert_eq!(here(&list, &win).len(), 2);
        assert_eq!(
            here(&list, &mac)
                .iter()
                .map(|p| p.id.as_str())
                .collect::<Vec<_>>(),
            vec!["y"]
        );
    }

    #[test]
    fn the_venv_imports_the_client_and_the_picture_is_written() {
        // A repository of its own: harness/soak with the runner and a video, and a client to import.
        let repo = std::env::temp_dir().join(format!("soak-venv-{}", std::process::id()));
        let soak = repo.join("harness").join("soak");
        let client = repo
            .join("clients")
            .join("python")
            .join("src")
            .join("termpaper");
        std::fs::create_dir_all(soak.join("media")).unwrap();
        std::fs::create_dir_all(&client).unwrap();
        std::fs::write(
            client.join("__init__.py"),
            "Termpaper = None
",
        )
        .unwrap();
        std::fs::copy(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../soak/program.py"),
            soak.join("program.py"),
        )
        .unwrap();
        std::fs::write(soak.join("media").join("clip.webm"), b"not a video").unwrap();
        let files = repo.join("files");
        let bases = vec!["python3".to_string(), "python".to_string()];
        match prepare(&soak, &files, &bases, cfg!(windows), "test") {
            Ok((python, media)) => {
                assert_eq!(python, venv_python(&soak.join(".venv-test"), cfg!(windows)));
                let out = crate::spawn::helper(&python)
                    .args([
                        "-c",
                        "import termpaper, sys; print(termpaper.__file__); print(sys.prefix)",
                    ])
                    .output()
                    .unwrap();
                let text = String::from_utf8_lossy(&out.stdout);
                assert!(text.contains("clients"), "{text}");
                assert!(text.contains(".venv"), "{text}");
                assert!(media.picture.is_file());
                assert_eq!(media.clip, soak.join("media").join("clip.webm"));
                // Made once: a second setup keeps it.
                assert!(prepare(&soak, &files, &bases, cfg!(windows), "test").is_ok());
                // Another platform's beside it, from the same checkout: its own.
                assert_ne!(venv_name("windows"), venv_name("wsl"));
            }
            Err(e) if e.contains("no venv made") => eprintln!("skipped: {e}"),
            Err(e) if e.contains("not Python 3.10") => eprintln!("skipped: {e}"),
            Err(e) => panic!("{e}"),
        }
        let _ = std::fs::remove_dir_all(&repo);
    }

    #[test]
    fn the_runner_says_the_programs_exit_and_writes_a_picture() {
        let soak = Path::new(env!("CARGO_MANIFEST_DIR")).join("../soak");
        let dir = std::env::temp_dir().join(format!("soak-programs-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("three.py");
        std::fs::write(
            &script,
            "import sys\nprint('ran', sys.argv[1:])\nsys.exit(3)\n",
        )
        .unwrap();
        for python in ["python3", "python"] {
            let Ok(out) = crate::spawn::helper(python)
                .arg("-I")
                .arg(soak.join("program.py"))
                .arg("t")
                .arg(&script)
                .arg("x")
                .output()
            else {
                continue;
            };
            let text = String::from_utf8_lossy(&out.stdout).to_string();
            if !text.contains("soak-program-t start") {
                continue; // not a real python (a shortcut to a store)
            }
            assert!(text.contains("ran ['x']"), "{text}");
            assert_eq!(exit_code(&text, "t"), Some(3), "{text}");
            let media = crate::spawn::helper(python)
                .arg(soak.join("program.py"))
                .arg("--media")
                .arg(&dir)
                .output()
                .unwrap();
            assert!(media.status.success());
            let png = std::fs::read(dir.join("picture.png")).unwrap();
            assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
            let _ = std::fs::remove_dir_all(&dir);
            return;
        }
        let _ = std::fs::remove_dir_all(&dir);
        eprintln!("skipped: no python");
    }
}
