//! A shell's icon made from its name (reference/designs/shell-config.md, Icons): a shell whose shells file
//! names no icon, or names one that cannot be used, shows one made here, never a generic one. Each is a
//! 16×16 SVG in the style the shipped icons had: a rounded box in a fill, its border in a lighter tint,
//! one glyph over it. Known shells (PowerShell, Windows PowerShell, Command Prompt, Bash, Zsh, Fish, and
//! some common others) have their own glyph and colors, those of the icons once shipped for them; any
//! other is made from its name: its first word's first letter, a fill picked by a hash of the name from
//! a palette, and a border picked by the hash too. Every glyph is at least WCAG AA (4.5:1) on its fill.
//!
//! The icons are files in the config folder's `shell-icons/` (`ensure`), written the first time a shell is
//! listed without one, and again should the file be deleted; one already there is used as it is, so a
//! user may change it.

use std::path::{Path, PathBuf};

/// The folder of the made icons, in the config folder.
pub const DIR: &str = "shell-icons";

/// A border round the box.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Border {
    /// A line in the border color, as the shipped icons had.
    Solid,
    /// No line: the fill alone.
    None,
    /// A line, and a thinner one inside it.
    Double,
    /// A dashed line.
    Dashed,
}

/// A made icon: what it shows, and its SVG.
#[derive(Clone, Debug, PartialEq)]
pub struct Icon {
    /// What the glyph is: a known shell's (`"prompt"`, `"dollar"`, ...) or `"letter X"`.
    pub glyph: String,
    pub fill: &'static str,
    pub stroke: &'static str,
    /// The glyph's color.
    pub ink: &'static str,
    pub border: Border,
    /// The box's corners round (2.5) or nearly square (0.75).
    pub round: bool,
    pub svg: String,
}

/// The fills (and their borders' tints) a shell with no known look takes, by a hash of its name: dark
/// enough that white is AA on each (tested).
const PALETTE: [(&str, &str); 12] = [
    ("#7a2e2e", "#e08a8a"),
    ("#7a4a12", "#e0a860"),
    ("#5c5410", "#d6c860"),
    ("#2f5d1e", "#93cf7a"),
    ("#155447", "#6fcfb8"),
    ("#1b4d6b", "#76b6e0"),
    ("#2a3a7a", "#8fa0e6"),
    ("#4b2a6e", "#b79ae0"),
    ("#6e2453", "#e08ac0"),
    ("#3d3d3d", "#a8a8a8"),
    ("#5a3825", "#c99a7a"),
    ("#204060", "#8fb3d6"),
];

const WHITE: &str = "#ffffff";
const BLACK: &str = "#111111";

/// The glyphs: each drawn in `ink`, on `fill` (a cut-out in the glyph takes the fill's color).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Glyph {
    /// `>_`: PowerShell's.
    Prompt,
    /// `C:\`: Command Prompt's.
    Drive,
    /// `$`: Bash's.
    Dollar,
    /// `%`: Zsh's.
    Percent,
    /// A fish.
    Fish,
    /// A branch: Git Bash's.
    Branch,
    /// A ring of three: Ubuntu's.
    Ring,
    /// A swirl: Debian's.
    Swirl,
    /// A penguin: WSL's and Linux's.
    Penguin,
    /// `»`: Nushell's.
    Chevrons,
    /// `ε`: Elvish's.
    Epsilon,
    /// `x`: xonsh's.
    Cross,
    /// A key: SSH's.
    Key,
    /// `>>>`: Python's.
    Repl,
    /// A hexagon: Node's.
    Hexagon,
}

impl Glyph {
    fn name(self) -> &'static str {
        match self {
            Glyph::Prompt => "prompt",
            Glyph::Drive => "drive",
            Glyph::Dollar => "dollar",
            Glyph::Percent => "percent",
            Glyph::Fish => "fish",
            Glyph::Branch => "branch",
            Glyph::Ring => "ring",
            Glyph::Swirl => "swirl",
            Glyph::Penguin => "penguin",
            Glyph::Chevrons => "chevrons",
            Glyph::Epsilon => "epsilon",
            Glyph::Cross => "cross",
            Glyph::Key => "key",
            Glyph::Repl => "repl",
            Glyph::Hexagon => "hexagon",
        }
    }

    /// Its SVG, in `c` on `fill`. The first five are the shipped icons' own.
    fn svg(self, c: &str, fill: &str) -> String {
        match self {
            Glyph::Prompt => format!(
                r#"<path d="M3.5 5 7 8l-3.5 3" fill="none" stroke="{c}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M8.5 11.25h4" stroke="{c}" stroke-width="1.6" stroke-linecap="round"/>"#
            ),
            Glyph::Drive => format!(
                r#"<path d="M7 5.4A2.6 2.6 0 1 0 7 10.6" fill="none" stroke="{c}" stroke-width="1.5" stroke-linecap="round"/><circle cx="8.9" cy="6.4" r="0.85" fill="{c}"/><circle cx="8.9" cy="9.6" r="0.85" fill="{c}"/><path d="M10.6 5.2 13 10.8" stroke="{c}" stroke-width="1.4" stroke-linecap="round"/>"#
            ),
            Glyph::Dollar => format!(
                r#"<path d="M10 5.6C9.6 5 8.9 4.7 8 4.7c-1.3 0-2 .7-2 1.6 0 2 4 1.2 4 3.4 0 .9-.8 1.6-2.1 1.6-1 0-1.7-.4-2.1-1" fill="none" stroke="{c}" stroke-width="1.4" stroke-linecap="round"/><path d="M8 3.4v9.2" stroke="{c}" stroke-width="1.2" stroke-linecap="round"/>"#
            ),
            Glyph::Percent => format!(
                r#"<circle cx="5.3" cy="5.6" r="1.5" fill="none" stroke="{c}" stroke-width="1.3"/><circle cx="10.7" cy="10.4" r="1.5" fill="none" stroke="{c}" stroke-width="1.3"/><path d="M11.2 4.6 4.8 11.4" stroke="{c}" stroke-width="1.4" stroke-linecap="round"/>"#
            ),
            Glyph::Fish => format!(
                r#"<path d="M2.8 8c1.4-2 3.2-3 5.2-3 2 0 3.4 1.2 4 3-.6 1.8-2 3-4 3-2 0-3.8-1-5.2-3z" fill="{c}"/><path d="M11.6 8 14 5.6v4.8z" fill="{c}"/><circle cx="5.4" cy="7.4" r="0.7" fill="{fill}"/>"#
            ),
            Glyph::Branch => format!(
                r#"<circle cx="5.2" cy="4.6" r="1.3" fill="none" stroke="{c}" stroke-width="1.2"/><circle cx="5.2" cy="11.4" r="1.3" fill="none" stroke="{c}" stroke-width="1.2"/><circle cx="10.8" cy="6" r="1.3" fill="none" stroke="{c}" stroke-width="1.2"/><path d="M5.2 5.9v4.2M10.8 7.3c0 2-2 2.4-4.4 3.3" fill="none" stroke="{c}" stroke-width="1.2" stroke-linecap="round"/>"#
            ),
            Glyph::Ring => format!(
                r#"<circle cx="8" cy="8" r="2.7" fill="none" stroke="{c}" stroke-width="1.3"/><circle cx="8" cy="4.2" r="1.2" fill="{c}" stroke="{fill}" stroke-width="0.7"/><circle cx="4.7" cy="9.9" r="1.2" fill="{c}" stroke="{fill}" stroke-width="0.7"/><circle cx="11.3" cy="9.9" r="1.2" fill="{c}" stroke="{fill}" stroke-width="0.7"/>"#
            ),
            Glyph::Swirl => format!(
                r#"<path d="M9.4 11.2A3.6 3.6 0 1 1 11.4 7.6c0 1.5-1.2 2.6-2.6 2.6A1.9 1.9 0 0 1 6.9 8.3c0-1 .8-1.7 1.7-1.7" fill="none" stroke="{c}" stroke-width="1.4" stroke-linecap="round"/>"#
            ),
            Glyph::Penguin => format!(
                r#"<path d="M8 3.5c-1.6 0-2.4 1.3-2.4 3 0 1.1-1.4 2.3-1.4 3.7 0 1.3 1.6 2.2 3.8 2.2s3.8-.9 3.8-2.2c0-1.4-1.4-2.6-1.4-3.7 0-1.7-.8-3-2.4-3z" fill="none" stroke="{c}" stroke-width="1.2" stroke-linejoin="round"/><circle cx="7.1" cy="6.2" r="0.55" fill="{c}"/><circle cx="8.9" cy="6.2" r="0.55" fill="{c}"/><path d="M7.2 7.4h1.6L8 8.4z" fill="{c}"/>"#
            ),
            Glyph::Chevrons => format!(
                r#"<path d="M3.8 5 6.8 8l-3 3M8.4 5l3 3-3 3" fill="none" stroke="{c}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"#
            ),
            Glyph::Epsilon => format!(
                r#"<path d="M10.6 5.3C10.1 4.9 9.3 4.6 8.4 4.6c-1.5 0-2.5.8-2.5 1.8S6.9 8 8.3 8h1.1M8.3 8C6.8 8 5.6 8.8 5.6 9.8s1 1.8 2.8 1.8c.9 0 1.7-.3 2.3-.7" fill="none" stroke="{c}" stroke-width="1.4" stroke-linecap="round"/>"#
            ),
            Glyph::Cross => format!(
                r#"<path d="M5.2 5.2l5.6 5.6M10.8 5.2l-5.6 5.6" stroke="{c}" stroke-width="1.6" stroke-linecap="round"/>"#
            ),
            Glyph::Key => format!(
                r#"<circle cx="5.4" cy="8" r="2.1" fill="none" stroke="{c}" stroke-width="1.3"/><path d="M7.5 8h5.2M11 8v2M12.7 8v1.6" fill="none" stroke="{c}" stroke-width="1.3" stroke-linecap="round"/>"#
            ),
            Glyph::Repl => format!(
                r#"<path d="M2.8 5.6 5 8l-2.2 2.4M6.4 5.6 8.6 8l-2.2 2.4M10 5.6 12.2 8 10 10.4" fill="none" stroke="{c}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>"#
            ),
            Glyph::Hexagon => format!(
                r#"<path d="M8 3.6l3.8 2.2v4.4L8 12.4l-3.8-2.2V5.8z" fill="none" stroke="{c}" stroke-width="1.3" stroke-linejoin="round"/>"#
            ),
        }
    }
}

/// A known shell's look: its glyph, fill, border tint and ink, in the shipped icons' solid round box.
struct Known {
    glyph: Glyph,
    fill: &'static str,
    stroke: &'static str,
    ink: &'static str,
}

const fn known(glyph: Glyph, fill: &'static str, stroke: &'static str) -> Known {
    Known {
        glyph,
        fill,
        stroke,
        ink: WHITE,
    }
}

/// The program's name in `command`: past its folders, without `.exe`, in lower case.
fn program(command: &str) -> String {
    let base = command
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .to_lowercase();
    base.strip_suffix(".exe")
        .map(str::to_string)
        .unwrap_or(base)
}

/// The look of a shell known by its name (or its id or program, as hints), else None.
fn known_look(name: &str, id: &str, command: &str) -> Option<Known> {
    let name = name.to_lowercase();
    let words: Vec<&str> = name
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    let id = id.to_lowercase();
    let prog = program(command);
    let has = |w: &str| words.contains(&w);
    let is = |w: &str| has(w) || id == w || prog == w;
    let developer = has("developer") || name.contains("visual studio");

    // Visual Studio's developer shells: its purple, with the prompt or the drive.
    if developer && (name.contains("powershell") || prog == "pwsh" || prog == "powershell") {
        return Some(known(Glyph::Prompt, "#5c2d91", "#b9a0e0"));
    }
    if developer && (name.contains("command prompt") || prog == "cmd") {
        return Some(known(Glyph::Drive, "#5c2d91", "#b9a0e0"));
    }
    // The shipped icons' looks, exactly.
    if name.contains("windows powershell") || prog == "powershell" || id == "windows-powershell" {
        return Some(known(Glyph::Prompt, "#2f6db5", "#a9c8ef"));
    }
    if name.contains("powershell") || prog == "pwsh" || id == "pwsh" {
        return Some(known(Glyph::Prompt, "#1d3f73", "#5f8fd6"));
    }
    if name.contains("command prompt") || is("cmd") {
        return Some(Known {
            glyph: Glyph::Drive,
            fill: "#101010",
            stroke: "#9a9a9a",
            ink: "#d8d8d8",
        });
    }
    // Before Bash: Git's Bash, and the distributions WSL runs (a WSL entry is often named for its one).
    if has("git") || id.contains("git-bash") || id.contains("gitbash") {
        return Some(known(Glyph::Branch, "#9c3a1e", "#f0a080"));
    }
    if is("ubuntu") || id.contains("ubuntu") {
        return Some(known(Glyph::Ring, "#b5441a", "#f39c72"));
    }
    if is("debian") || id.contains("debian") {
        return Some(known(Glyph::Swirl, "#8a1538", "#e87a9a"));
    }
    if is("wsl") || has("linux") || id.starts_with("wsl") {
        return Some(known(Glyph::Penguin, "#2b2f3a", "#f0b429"));
    }
    if is("bash") {
        return Some(known(Glyph::Dollar, "#24452c", "#7cbf8a"));
    }
    if is("zsh") {
        return Some(known(Glyph::Percent, "#3d2a5c", "#b39ddb"));
    }
    if is("fish") {
        return Some(known(Glyph::Fish, "#164f55", "#6fc7cf"));
    }
    if is("nu") || is("nushell") {
        return Some(known(Glyph::Chevrons, "#2f5d3a", "#8fd19e"));
    }
    if is("elvish") {
        return Some(known(Glyph::Epsilon, "#4a3b1f", "#d9b36a"));
    }
    if is("xonsh") {
        return Some(known(Glyph::Cross, "#6b2d2d", "#e39a9a"));
    }
    if is("ssh") || has("remote") {
        return Some(known(Glyph::Key, "#2d3748", "#a0aec0"));
    }
    if is("python") || is("python3") || is("ipython") || is("py") {
        return Some(known(Glyph::Repl, "#2b5b84", "#ffd343"));
    }
    if is("node") || has("nodejs") {
        return Some(known(Glyph::Hexagon, "#2f5f2b", "#8cc84b"));
    }
    None
}

/// FNV-1a over the name, in lower case and trimmed: the same name, the same icon, on every machine.
fn hash(name: &str) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for b in name.trim().to_lowercase().bytes() {
        h ^= u32::from(b);
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

/// The name's most telling letter: its first word's first letter or digit, in capitals (`None` for a
/// name of neither).
fn letter(name: &str) -> Option<String> {
    let c = name.chars().find(|c| c.is_alphanumeric())?;
    let upper: String = c.to_uppercase().collect();
    Some(if upper.chars().count() == 1 {
        upper
    } else {
        c.to_string()
    })
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The box, in `fill`, with its `border` in `stroke`, its corners round or nearly square.
fn frame(fill: &str, stroke: &str, border: Border, round: bool) -> String {
    let rx = if round { "2.5" } else { "0.75" };
    let rect = r#"<rect x="0.5" y="1.5" width="15" height="13""#;
    match border {
        Border::Solid => format!(r#"{rect} rx="{rx}" fill="{fill}" stroke="{stroke}"/>"#),
        Border::None => format!(r#"{rect} rx="{rx}" fill="{fill}"/>"#),
        Border::Dashed => format!(
            r#"{rect} rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-dasharray="2 1.2"/>"#
        ),
        Border::Double => {
            let inner_rx = if round { "1.5" } else { "0.4" };
            format!(
                r#"{rect} rx="{rx}" fill="{fill}" stroke="{stroke}"/><rect x="2" y="3" width="12" height="10" rx="{inner_rx}" fill="none" stroke="{stroke}" stroke-width="0.6"/>"#
            )
        }
    }
}

fn svg(frame: &str, glyph: &str) -> String {
    format!(r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">{frame}{glyph}</svg>"#)
}

/// The icon for the shell named `name`, with its `id` and `command` as hints: a known shell's look, else
/// one made from its name.
pub fn icon_for(name: &str, id: &str, command: &str) -> Icon {
    if let Some(k) = known_look(name, id, command) {
        return Icon {
            glyph: k.glyph.name().to_string(),
            fill: k.fill,
            stroke: k.stroke,
            ink: k.ink,
            border: Border::Solid,
            round: true,
            svg: svg(
                &frame(k.fill, k.stroke, Border::Solid, true),
                &k.glyph.svg(k.ink, k.fill),
            ),
        };
    }
    let h = hash(name);
    let (fill, stroke) = PALETTE[(h % PALETTE.len() as u32) as usize];
    let border =
        [Border::Solid, Border::None, Border::Double, Border::Dashed][((h / 12) % 4) as usize];
    let round = (h / 48).is_multiple_of(2);
    let ink = ink_on(fill);
    // A name with no letter or digit (a symbol, a blank) takes the command's, else the prompt.
    let (glyph, mark) = match letter(name).or_else(|| letter(&program(command))) {
        Some(l) => (
            format!("letter {l}"),
            format!(
                r#"<text x="8" y="11.3" font-family="sans-serif" font-size="9" font-weight="700" text-anchor="middle" fill="{ink}">{}</text>"#,
                escape(&l)
            ),
        ),
        None => (
            Glyph::Prompt.name().to_string(),
            Glyph::Prompt.svg(ink, fill),
        ),
    };
    Icon {
        glyph,
        fill,
        stroke,
        ink,
        border,
        round,
        svg: svg(&frame(fill, stroke, border, round), &mark),
    }
}

/// White or near black on `fill`, whichever reads better.
fn ink_on(fill: &str) -> &'static str {
    if contrast(WHITE, fill) >= contrast(BLACK, fill) {
        WHITE
    } else {
        BLACK
    }
}

/// A `#rrggbb` color's relative luminance (WCAG 2).
fn luminance(hex: &str) -> f64 {
    let hex = hex.trim_start_matches('#');
    let channel = |i: usize| {
        // A short or non-ASCII color reads as black rather than panic (`contrast` is public).
        let byte = hex
            .get(i..i + 2)
            .and_then(|h| u8::from_str_radix(h, 16).ok())
            .unwrap_or(0);
        let v = f64::from(byte) / 255.0;
        if v <= 0.039_28 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    };
    0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4)
}

/// The WCAG contrast ratio of two `#rrggbb` colors.
pub fn contrast(a: &str, b: &str) -> f64 {
    let (la, lb) = (luminance(a), luminance(b));
    (la.max(lb) + 0.05) / (la.min(lb) + 0.05)
}

/// The file name of the icon made for the shell named `name`: its words in lower case joined by `-`
/// (`Windows PowerShell`: `windows-powershell.svg`), or for a name with no ASCII letter or digit, its hash.
pub fn file_name(name: &str) -> String {
    let mut slug = String::new();
    for c in name.trim().chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c.to_ascii_lowercase());
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug: String = slug.trim_end_matches('-').chars().take(48).collect();
    let slug = slug.trim_end_matches('-');
    if slug.is_empty() {
        format!("shell-{:08x}.svg", hash(name))
    } else {
        format!("{slug}.svg")
    }
}

/// The made icon's file for the shell named `name` in `dir` (the config folder's `shell-icons`): written
/// when it is not there (the first time, or since deleted), else used as it is.
pub fn ensure(dir: &Path, name: &str, id: &str, command: &str) -> std::io::Result<PathBuf> {
    let path = dir.join(file_name(name));
    if path.is_file() {
        return Ok(path);
    }
    std::fs::create_dir_all(dir)?;
    // Written whole, then put in place: a reader never sees half an icon.
    let part = dir.join(format!(".{}.{}.part", file_name(name), std::process::id()));
    std::fs::write(&part, icon_for(name, id, command).svg + "\n")?;
    match std::fs::rename(&part, &path) {
        Ok(()) => Ok(path),
        Err(e) => {
            let _ = std::fs::remove_file(&part);
            // Another window wrote it meanwhile: that one is as good.
            if path.is_file() {
                Ok(path)
            } else {
                Err(e)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_malformed_color_reads_as_black_without_panicking() {
        assert_eq!(luminance("#"), 0.0);
        assert_eq!(luminance("#é1"), 0.0);
        assert!((contrast(WHITE, "#1") - 21.0).abs() < 1e-9);
    }

    /// The icons once shipped in src-tauri/shells/icons, as they were.
    const SHIPPED: [(&str, &str, &str, &str); 6] = [
        (
            "PowerShell",
            "pwsh",
            "pwsh.exe",
            r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="0.5" y="1.5" width="15" height="13" rx="2.5" fill="#1d3f73" stroke="#5f8fd6"/><path d="M3.5 5 7 8l-3.5 3" fill="none" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M8.5 11.25h4" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round"/></svg>"##,
        ),
        (
            "Windows PowerShell",
            "windows-powershell",
            "powershell.exe",
            r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="0.5" y="1.5" width="15" height="13" rx="2.5" fill="#2f6db5" stroke="#a9c8ef"/><path d="M3.5 5 7 8l-3.5 3" fill="none" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M8.5 11.25h4" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round"/></svg>"##,
        ),
        (
            "Command Prompt",
            "cmd",
            "cmd.exe",
            r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="0.5" y="1.5" width="15" height="13" rx="2.5" fill="#101010" stroke="#9a9a9a"/><path d="M7 5.4A2.6 2.6 0 1 0 7 10.6" fill="none" stroke="#d8d8d8" stroke-width="1.5" stroke-linecap="round"/><circle cx="8.9" cy="6.4" r="0.85" fill="#d8d8d8"/><circle cx="8.9" cy="9.6" r="0.85" fill="#d8d8d8"/><path d="M10.6 5.2 13 10.8" stroke="#d8d8d8" stroke-width="1.4" stroke-linecap="round"/></svg>"##,
        ),
        (
            "Bash",
            "bash",
            "/bin/bash",
            r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="0.5" y="1.5" width="15" height="13" rx="2.5" fill="#24452c" stroke="#7cbf8a"/><path d="M10 5.6C9.6 5 8.9 4.7 8 4.7c-1.3 0-2 .7-2 1.6 0 2 4 1.2 4 3.4 0 .9-.8 1.6-2.1 1.6-1 0-1.7-.4-2.1-1" fill="none" stroke="#ffffff" stroke-width="1.4" stroke-linecap="round"/><path d="M8 3.4v9.2" stroke="#ffffff" stroke-width="1.2" stroke-linecap="round"/></svg>"##,
        ),
        (
            "Zsh",
            "zsh",
            "/bin/zsh",
            r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="0.5" y="1.5" width="15" height="13" rx="2.5" fill="#3d2a5c" stroke="#b39ddb"/><circle cx="5.3" cy="5.6" r="1.5" fill="none" stroke="#ffffff" stroke-width="1.3"/><circle cx="10.7" cy="10.4" r="1.5" fill="none" stroke="#ffffff" stroke-width="1.3"/><path d="M11.2 4.6 4.8 11.4" stroke="#ffffff" stroke-width="1.4" stroke-linecap="round"/></svg>"##,
        ),
        (
            "Fish",
            "fish",
            "/usr/bin/fish",
            r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="0.5" y="1.5" width="15" height="13" rx="2.5" fill="#164f55" stroke="#6fc7cf"/><path d="M2.8 8c1.4-2 3.2-3 5.2-3 2 0 3.4 1.2 4 3-.6 1.8-2 3-4 3-2 0-3.8-1-5.2-3z" fill="#ffffff"/><path d="M11.6 8 14 5.6v4.8z" fill="#ffffff"/><circle cx="5.4" cy="7.4" r="0.7" fill="#164f55"/></svg>"##,
        ),
    ];

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "termpaper-shell-icon-test-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_shipped_shells_get_the_icons_once_shipped_for_them() {
        for (name, id, command, was) in SHIPPED {
            assert_eq!(icon_for(name, id, command).svg, was, "{name}");
        }
        // Bash on Windows, by its full path: Bash's still.
        assert_eq!(
            icon_for("Bash", "bash", r"C:\Windows\System32\bash.exe").svg,
            SHIPPED[3].3
        );
    }

    #[test]
    fn common_shells_have_their_own_glyph() {
        let glyph = |name: &str, id: &str, command: &str| icon_for(name, id, command).glyph;
        assert_eq!(
            glyph("Git Bash", "git-bash", r"C:\Program Files\Git\bin\bash.exe"),
            "branch"
        );
        assert_eq!(glyph("Ubuntu", "wsl-ubuntu", "wsl.exe"), "ring");
        assert_eq!(glyph("Ubuntu-22.04", "u", "wsl.exe"), "ring");
        assert_eq!(glyph("Debian", "wsl-debian", "wsl.exe"), "swirl");
        assert_eq!(glyph("WSL", "wsl", "wsl.exe"), "penguin");
        assert_eq!(glyph("Nushell", "nu", "nu"), "chevrons");
        assert_eq!(glyph("Elvish", "elvish", "elvish"), "epsilon");
        assert_eq!(glyph("Xonsh", "xonsh", "xonsh"), "cross");
        assert_eq!(glyph("Server", "srv", "ssh"), "key");
        assert_eq!(glyph("Python", "py", "python3"), "repl");
        assert_eq!(glyph("Node", "node", "node"), "hexagon");
        assert_eq!(
            glyph(
                "Developer PowerShell for VS 2022",
                "devps",
                "powershell.exe"
            ),
            "prompt"
        );
        assert_eq!(
            icon_for(
                "Developer PowerShell for VS 2022",
                "devps",
                "powershell.exe"
            )
            .fill,
            "#5c2d91"
        );
        assert_eq!(
            glyph("Developer Command Prompt", "devcmd", "cmd.exe"),
            "drive"
        );
        // By its program, whatever its name.
        assert_eq!(glyph("My login", "mine", "/usr/local/bin/fish"), "fish");
    }

    #[test]
    fn another_shell_is_made_from_its_name_the_same_every_time() {
        let a = icon_for("Tcsh", "tcsh", "/bin/tcsh");
        assert_eq!(a, icon_for("Tcsh", "other", "/bin/tcsh"));
        assert_eq!(a.glyph, "letter T");
        assert!(a.svg.contains(">T</text>"), "{}", a.svg);
        assert!(a.svg.contains(r#"font-family="sans-serif""#));
        assert_eq!(icon_for("my shell", "x", "x").glyph, "letter M");
        assert_eq!(icon_for("  9front rc", "x", "x").glyph, "letter 9");
        assert_eq!(icon_for("éclair", "x", "x").glyph, "letter É");
        // No letter in the name: the command's, else the prompt.
        assert_eq!(icon_for("→", "x", "/opt/ksh").glyph, "letter K");
        assert_eq!(icon_for("→", "x", "").glyph, "prompt");
        // A name to escape.
        assert!(icon_for("<b>", "x", "").svg.contains(">B</text>"));
        assert!(!icon_for("&", "x", "&").svg.contains(">&<"));
    }

    #[test]
    fn names_pick_from_every_fill_border_and_corner() {
        let names: Vec<String> = (0..400).map(|i| format!("Shell {i}")).collect();
        let icons: Vec<Icon> = names.iter().map(|n| icon_for(n, "x", "x")).collect();
        for (fill, _) in PALETTE {
            assert!(icons.iter().any(|i| i.fill == fill), "{fill}");
        }
        for border in [Border::Solid, Border::None, Border::Double, Border::Dashed] {
            assert!(icons.iter().any(|i| i.border == border), "{border:?}");
        }
        assert!(icons.iter().any(|i| i.round) && icons.iter().any(|i| !i.round));
        let dashed = icons.iter().find(|i| i.border == Border::Dashed).unwrap();
        assert!(dashed.svg.contains("stroke-dasharray"));
        let none = icons.iter().find(|i| i.border == Border::None).unwrap();
        assert!(!none.svg.split("<text").next().unwrap().contains("stroke="));
        let double = icons.iter().find(|i| i.border == Border::Double).unwrap();
        assert_eq!(double.svg.matches("<rect").count(), 2);
    }

    #[test]
    fn every_glyph_reads_on_its_fill_at_wcag_aa() {
        for (fill, _) in PALETTE {
            assert!(contrast(ink_on(fill), fill) >= 4.5, "{fill}");
        }
        let mut names: Vec<String> = SHIPPED.iter().map(|s| s.0.to_string()).collect();
        names.extend(
            [
                "Git Bash",
                "Ubuntu",
                "Debian",
                "WSL",
                "Nushell",
                "Elvish",
                "Xonsh",
                "ssh",
                "Python",
                "Node",
                "Developer PowerShell",
                "Developer Command Prompt",
            ]
            .map(String::from),
        );
        names.extend((0..100).map(|i| format!("Shell {i}")));
        for name in names {
            let icon = icon_for(&name, "", "");
            let ratio = contrast(icon.ink, icon.fill);
            assert!(
                ratio >= 4.5,
                "{name}: {} on {} is {ratio:.2}",
                icon.ink,
                icon.fill
            );
        }
        assert!((contrast("#ffffff", "#000000") - 21.0).abs() < 1e-9);
    }

    #[test]
    fn file_names_are_the_names_words() {
        assert_eq!(file_name("Windows PowerShell"), "windows-powershell.svg");
        assert_eq!(file_name("Command Prompt"), "command-prompt.svg");
        assert_eq!(file_name("  Ubuntu-22.04 (WSL) "), "ubuntu-22-04-wsl.svg");
        assert_eq!(file_name("../../etc"), "etc.svg");
        let odd = file_name("→→");
        assert!(
            odd.starts_with("shell-") && odd.ends_with(".svg") && odd.len() == 18,
            "{odd}"
        );
        assert!(file_name(&"a".repeat(100)).len() <= 52);
    }

    #[test]
    fn an_icon_is_written_once_reused_and_written_again_when_deleted() {
        let dir = temp_dir().join(DIR);
        let path = ensure(&dir, "Tcsh", "tcsh", "/bin/tcsh").unwrap();
        assert_eq!(path, dir.join("tcsh.svg"));
        let made = std::fs::read_to_string(&path).unwrap();
        assert_eq!(made.trim_end(), icon_for("Tcsh", "tcsh", "/bin/tcsh").svg);
        // Changed by the user: used as it is.
        std::fs::write(&path, "<svg xmlns=\"http://www.w3.org/2000/svg\"/>").unwrap();
        assert_eq!(ensure(&dir, "Tcsh", "tcsh", "/bin/tcsh").unwrap(), path);
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "<svg xmlns=\"http://www.w3.org/2000/svg\"/>"
        );
        // Deleted: made again.
        std::fs::remove_file(&path).unwrap();
        ensure(&dir, "Tcsh", "tcsh", "/bin/tcsh").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), made);
        // Nothing half-written left behind.
        let names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, vec![std::ffi::OsString::from("tcsh.svg")]);
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }
}
