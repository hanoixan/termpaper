use clap::Parser;

#[derive(Parser, Debug, Clone, Default)]
#[command(name = "termpaper")]
pub struct Args {
    /// Shell executable to launch
    #[arg(short, long)]
    pub shell: Option<String>,
}
