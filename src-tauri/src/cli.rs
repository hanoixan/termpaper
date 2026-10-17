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
}
