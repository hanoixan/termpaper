//! `termpaper -w` / `-W`: a new Termpaper window running a command as the calling shell would.
//!
//! The caller (`client`) sends the running app a `protocol::Request` over the user's local
//! `channel`, starting the app if none runs; the app (`app`, through `server`) opens a window
//! placed by `bounds`, whose pane runs the command as `launch` says, in the shell `caller` found,
//! and tells the caller the pane's exit.
//!
//! Public for the tests in `tests/` (a server of their own, a real caller process).

pub mod app;
pub mod bounds;
pub mod caller;
pub mod channel;
pub mod client;
pub mod launch;
pub mod protocol;
pub mod server;
pub mod start;
pub mod termenv;
