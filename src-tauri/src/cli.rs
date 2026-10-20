use clap::Parser;

#[derive(Parser, Debug, Clone, Default)]
#[command(name = "termpaper")]
pub struct Args {
    /// Shell executable to launch
    #[arg(short, long)]
    pub shell: Option<String>,
    /// Run a built-in self-test (for example "canvas"), write a report and exit
    #[arg(long = "self-test")]
    pub self_test: Option<String>,
    /// Where --self-test writes its JSON report
    #[arg(long)]
    pub report: Option<String>,
    /// Let --self-test take the focus and send real input (clicks, keys) for the scenes that need it;
    /// also TERMPAPER_SELFTEST_REAL_INPUT=1. Without it the window never takes the focus and those
    /// scenes are skipped
    #[arg(long = "real-input")]
    pub real_input: bool,
}
