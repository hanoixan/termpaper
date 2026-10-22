use clap::Parser;

#[derive(Parser, Debug, Clone, Default)]
#[command(name = "termpaper")]
pub struct Args {
    /// Shell executable to launch
    #[arg(short, long)]
    pub shell: Option<String>,
    /// Run a built-in self-test ("canvas", "render" or "app"), write a report and exit. Its windows
    /// never take the focus, and it keeps its state in a scratch profile (--profile, or a new folder
    /// under the temp folder)
    #[arg(long = "self-test")]
    pub self_test: Option<String>,
    /// Where --self-test writes its JSON report
    #[arg(long)]
    pub report: Option<String>,
    /// A profile folder holding everything the run keeps: settings, saved sessions, presets, the log
    /// and the WebView2 data. Such a run never forwards to (or hears from) another running Termpaper
    #[arg(long)]
    pub profile: Option<String>,
}
