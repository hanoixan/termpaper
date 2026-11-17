//! The load and soak test (`--soak`, reference/designs/soak-test.md): its plan (config.rs), its run
//! (engine.rs), its protocol programs (programs.rs), its samples (sample.rs) and their analysis and
//! report (analysis.rs).

pub mod analysis;
pub mod config;
pub mod engine;
pub mod programs;
pub mod sample;
