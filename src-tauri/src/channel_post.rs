//! Channel messages that never get lost. A channel message from a thread other than the main one is a
//! script posted to the main thread's message queue (Windows: `PostMessageW`), which holds 10,000 at
//! most. Past that the post fails, and Tauri's channel, which has given the message its index, drops it:
//! the window's channel delivers in index order, so it would wait for that index for ever, and the pane's
//! output would stop for good. `intercept` (the app's `channel_interceptor`) posts each message itself,
//! with its index; a post that fails waits in `RETRIES` and is posted again, after the messages before
//! it, until it goes. Messages that go meanwhile wait in the window for it, in order. A message is given
//! up only when the app is exiting, or after `GIVE_UP` (a main thread stopped that long).
//!
//! Only Windows' posts fail this way. Elsewhere (tao's event loop on GTK and AppKit) a post fails only
//! once the loop has closed, so `intercept` leaves the message to Tauri, which fetches large ones as
//! binary rather than evaluating them as base64. Tauri's end-of-channel mark does not come through
//! `intercept`: if its post fails, the window keeps that channel's callback.

use base64::Engine;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::{CallbackFn, InvokeResponseBody};

/// Raw output below this goes as a JSON array of bytes (as Tauri sends it), the rest as base64.
const SMALL_RAW: usize = 1024;

/// How long a message is posted again before it is given up.
pub const GIVE_UP: Duration = Duration::from_secs(60);

/// Messages posted again are said in one line at most this often.
const LOG_EVERY: Duration = Duration::from_secs(10);

/// The longest wait between two posts of a message.
const MOST_BACK_OFF: Duration = Duration::from_millis(64);

/// The app is exiting: its event loop takes no more posts.
static EXITING: AtomicBool = AtomicBool::new(false);

/// A message to post: true once it went.
type Post = Box<dyn Fn() -> bool + Send>;

struct Waiting {
    post: Post,
    /// The channel's id (its output's epoch, for a pane: see the stall line).
    channel: u32,
    since: Instant,
}

#[derive(Default)]
struct Retries {
    queue: Mutex<RetryState>,
    wake: Condvar,
}

#[derive(Default)]
struct RetryState {
    waiting: VecDeque<Waiting>,
    /// The retry thread has started.
    started: bool,
    /// Messages posted again since the last line about them, and the longest one waited.
    retried: u64,
    longest: Duration,
}

static RETRIES: std::sync::LazyLock<Retries> = std::sync::LazyLock::new(Retries::default);

/// The app is exiting: messages still waiting are given up, unlogged.
pub fn exiting() {
    EXITING.store(true, Ordering::SeqCst);
    RETRIES.wake.notify_all();
}

/// The script that hands channel `callback` its message `index`: what Tauri's channel evaluates.
pub fn script(callback: CallbackFn, index: usize, body: &InvokeResponseBody) -> String {
    let message = match body {
        InvokeResponseBody::Json(json) => json.clone(),
        InvokeResponseBody::Raw(bytes) if bytes.len() < SMALL_RAW => {
            let array = serde_json::to_string(bytes).unwrap_or_else(|_| "[]".into());
            format!("new Uint8Array({array}).buffer")
        }
        InvokeResponseBody::Raw(bytes) => {
            let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
            format!(
                "((s) => {{ const b = atob(s), u = new Uint8Array(b.length); \
                 for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u.buffer; }})('{b64}')"
            )
        }
    };
    format!(
        "window.__TAURI_INTERNALS__.runCallback({}, {{ message: {message}, index: {index} }})",
        callback.0
    )
}

/// The app's channel interceptor: on Windows, posts the message itself, again until it goes; elsewhere
/// false, for Tauri to send it (see the module).
pub fn intercept<R: tauri::Runtime>(
    webview: &tauri::Webview<R>,
    callback: CallbackFn,
    index: usize,
    body: &InvokeResponseBody,
) -> bool {
    if !cfg!(windows) {
        return false;
    }
    let (webview, script) = (webview.clone(), script(callback, index, body));
    post(
        callback.0,
        Box::new(move || webview.eval(script.as_str()).is_ok()),
    );
    true
}

/// Posts at once, unless earlier messages wait: then, or if the post fails, it waits behind them.
fn post(channel: u32, post: Post) {
    let mut state = RETRIES
        .queue
        .lock()
        .unwrap_or_else(crate::applog::recovered);
    if state.waiting.is_empty() && post() {
        return;
    }
    state.waiting.push_back(Waiting {
        post,
        channel,
        since: Instant::now(),
    });
    if !state.started {
        state.started = true;
        std::thread::spawn(retry_loop);
    }
    RETRIES.wake.notify_all();
}

/// Posts the waiting messages again, oldest first, waiting longer each time a post fails.
fn retry_loop() {
    let mut back_off = Duration::from_millis(1);
    let mut logged: Option<Instant> = None;
    let mut state = RETRIES
        .queue
        .lock()
        .unwrap_or_else(crate::applog::recovered);
    loop {
        let Some(front) = state.waiting.front() else {
            let since = logged.map_or(LOG_EVERY, |t| t.elapsed());
            if state.retried > 0 && since >= LOG_EVERY {
                crate::applog::warn(&format!(
                    "channel messages: {} posted again after the main thread's queue was full (the longest waited {} ms)",
                    state.retried,
                    state.longest.as_millis()
                ));
                (state.retried, state.longest) = (0, Duration::ZERO);
                logged = Some(Instant::now());
            }
            // With a line still to say, it is said once LOG_EVERY has passed, if nothing comes first.
            state = if state.retried > 0 {
                RETRIES
                    .wake
                    .wait_timeout(state, LOG_EVERY.saturating_sub(since))
                    .unwrap_or_else(crate::applog::recovered)
                    .0
            } else {
                RETRIES
                    .wake
                    .wait(state)
                    .unwrap_or_else(crate::applog::recovered)
            };
            continue;
        };
        if EXITING.load(Ordering::SeqCst) {
            state.waiting.clear();
            continue;
        }
        let waited = front.since.elapsed();
        if (front.post)() {
            state.waiting.pop_front();
            state.retried += 1;
            state.longest = state.longest.max(waited);
            back_off = Duration::from_millis(1);
            continue;
        }
        if waited >= GIVE_UP {
            let channel = front.channel;
            state.waiting.pop_front();
            crate::applog::error(&format!(
                "channel {channel}: a message given up after {} s, the main thread taking no posts (its pane's output stops)",
                waited.as_secs()
            ));
            continue;
        }
        // The lock goes while it waits: new messages queue meanwhile.
        drop(state);
        std::thread::sleep(back_off);
        back_off = (back_off * 2).min(MOST_BACK_OFF);
        state = RETRIES
            .queue
            .lock()
            .unwrap_or_else(crate::applog::recovered);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;

    #[test]
    fn the_script_hands_the_channel_its_message_and_index() {
        let json = script(
            CallbackFn(7),
            3,
            &InvokeResponseBody::Json("{\"exit\":0}".into()),
        );
        assert_eq!(
            json,
            "window.__TAURI_INTERNALS__.runCallback(7, { message: {\"exit\":0}, index: 3 })"
        );
        let small = script(CallbackFn(7), 4, &InvokeResponseBody::Raw(b"hi".to_vec()));
        assert!(
            small.contains("message: new Uint8Array([104,105]).buffer, index: 4 }"),
            "{small}"
        );
        let big = script(
            CallbackFn(7),
            5,
            &InvokeResponseBody::Raw(vec![b'y'; SMALL_RAW]),
        );
        let b64 = base64::engine::general_purpose::STANDARD.encode(vec![b'y'; SMALL_RAW]);
        assert!(big.contains(&format!("('{b64}'), index: 5 }}")), "{big}");
    }

    /// A post that fails is posted again, after the ones before it, until it goes; the ones after it
    /// wait behind it.
    #[test]
    fn a_failed_post_is_posted_again_in_order() {
        let order = Arc::new(Mutex::new(Vec::new()));
        let fails = Arc::new(AtomicUsize::new(3));
        let made = |n: usize| -> Post {
            let (order, fails) = (order.clone(), fails.clone());
            Box::new(move || {
                if n == 1 && fails.load(Ordering::SeqCst) > 0 {
                    fails.fetch_sub(1, Ordering::SeqCst);
                    return false;
                }
                order.lock().unwrap().push(n);
                true
            })
        };
        post(1, made(1));
        post(1, made(2));
        post(1, made(3));
        let deadline = Instant::now() + Duration::from_secs(5);
        while order.lock().unwrap().len() < 3 {
            assert!(Instant::now() < deadline, "not all posted");
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(*order.lock().unwrap(), vec![1, 2, 3]);
    }
}
