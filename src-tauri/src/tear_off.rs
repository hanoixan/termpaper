//! What a torn-off tab takes to the window that adopts it (its layout, each
//! pane's history, content, consent and exit), held here under a one-time
//! token rather than in storage the windows share.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::session::SessionManager;

struct Offer {
    /// The frontend's description of the tab, opaque here.
    payload: String,
    /// The tab's live sessions, adopted by the window that claims it.
    sessions: Vec<String>,
    until: Instant,
    /// The window opened for it, once one is.
    target: Option<String>,
}

/// Torn-off tabs no window has claimed yet, by token.
#[derive(Default)]
pub struct TearOffs(Mutex<HashMap<String, Offer>>);

impl TearOffs {
    /// Keeps a torn-off tab for a window to claim within `within`; its token.
    /// `release` (restarting the sessions' own wait, so it ends no sooner than
    /// the offer) runs before any claim of the token can.
    pub fn offer(
        &self,
        payload: String,
        sessions: Vec<String>,
        within: Duration,
        release: impl FnOnce(&[String]),
    ) -> String {
        self.offer_as(
            uuid::Uuid::new_v4().to_string(),
            payload,
            sessions,
            within,
            release,
        )
    }

    /// `offer` under a token of the caller's (a parked window's, `parked_token`): an earlier offer under it
    /// is replaced, its sessions left to their own wait.
    pub fn offer_as(
        &self,
        token: String,
        payload: String,
        sessions: Vec<String>,
        within: Duration,
        release: impl FnOnce(&[String]),
    ) -> String {
        let mut offers = self.locked();
        release(&sessions);
        offers.insert(
            token.clone(),
            Offer {
                payload,
                sessions,
                until: Instant::now() + within,
                target: None,
            },
        );
        token
    }

    /// The tab and its sessions, to the first window that asks in time; nothing
    /// to later ones. `take` (adopting the sessions) runs before any other
    /// claim or `extend` of the token can.
    pub fn claim(
        &self,
        token: &str,
        take: impl FnOnce(&[String]),
    ) -> Option<(String, Vec<String>)> {
        let offer = self.locked().remove(token)?;
        take(&offer.sessions);
        Some((offer.payload, offer.sessions))
    }

    /// Window `target` is to be opened for the tab: it may take `within` to claim it.
    /// The tab's sessions, or None if it was claimed (or expired) meanwhile.
    /// `retarget` (releasing the sessions to that window) runs before any
    /// claim of the token can.
    pub fn extend(
        &self,
        token: &str,
        target: &str,
        within: Duration,
        retarget: impl FnOnce(&[String]),
    ) -> Option<Vec<String>> {
        let mut offers = self.locked();
        let offer = offers.get_mut(token)?;
        offer.until = Instant::now() + within;
        offer.target = Some(target.to_string());
        retarget(&offer.sessions);
        Some(offer.sessions.clone())
    }

    /// Every parked window (offered under `parked_token`), taken: its window id, payload and sessions.
    pub fn take_parked(&self) -> Vec<(String, String, Vec<String>)> {
        let mut offers = self.locked();
        let tokens: Vec<String> = offers
            .keys()
            .filter(|t| t.starts_with("window:"))
            .cloned()
            .collect();
        tokens
            .into_iter()
            .filter_map(|t| {
                let offer = offers.remove(&t)?;
                Some((
                    t["window:".len()..].to_string(),
                    offer.payload,
                    offer.sessions,
                ))
            })
            .collect()
    }

    /// Something is offered under `token`, unclaimed and in time.
    pub fn has(&self, token: &str) -> bool {
        self.locked().contains_key(token)
    }

    /// Window `label`, opened for a tab, closed or reloaded before claiming it: its offer goes.
    pub fn forget_target(&self, label: &str) {
        self.locked()
            .retain(|_, o| o.target.as_deref() != Some(label));
    }

    /// The offers, the expired ones dropped.
    fn locked(&self) -> std::sync::MutexGuard<'_, HashMap<String, Offer>> {
        let mut offers = self.0.lock().unwrap_or_else(crate::applog::recovered);
        let now = Instant::now();
        offers.retain(|_, o| o.until > now);
        offers
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.0.lock().unwrap().len()
    }
}

/// A torn-off tab (its sessions released) is offered under the token returned,
/// for one window to claim within `within`.
pub fn offer_tab(
    offers: &TearOffs,
    sessions: &SessionManager,
    payload: String,
    ids: Vec<String>,
    within: Duration,
) -> String {
    offers.offer(payload, ids, within, |ids| {
        for id in ids {
            // Err only for a session that has already ended: nothing to hold.
            let _ = sessions.release(id, None, within);
        }
    })
}

/// The token a parked window is offered under: its window session's id (`set_window_session`), which the
/// page that comes back in its place (a reload, or the next run after a restart) claims it by.
pub fn parked_token(window_id: &str) -> String {
    format!("window:{window_id}")
}

/// How long a parked window's sessions wait for its page to come back (a reload: a page that loads slowly).
pub const PARKED_WAIT: Duration = Duration::from_secs(120);

/// A window parked before its page goes (a recycle, an app restart): its sessions released, and `payload`
/// (the frontend's description of every tab, with each pane's buffer at the moment its output was held)
/// offered under its window id, for the page that comes back to claim (`claim_tab` with `parked_token`).
pub fn park_window(
    offers: &TearOffs,
    sessions: &SessionManager,
    window_id: &str,
    payload: String,
    ids: Vec<String>,
    within: Duration,
) -> String {
    offers.offer_as(parked_token(window_id), payload, ids, within, |ids| {
        for id in ids {
            // Err only for a session that has already ended: nothing to hold.
            let _ = sessions.release(id, None, within);
        }
    })
}

/// Window `target` is to be opened for the tab offered under `token`: the tab
/// and its sessions wait `within` for it. False if a window has claimed it
/// meanwhile (or it expired): open none.
pub fn retarget_tab(
    offers: &TearOffs,
    sessions: &SessionManager,
    token: &str,
    target: &str,
    within: Duration,
) -> bool {
    offers
        .extend(token, target, within, |ids| {
            for id in ids {
                // Err only for a session that has already ended: nothing to hold.
                let _ = sessions.release(id, Some(target), within);
            }
        })
        .is_some()
}

/// Window `label` takes the tab offered under `token`: its sessions are adopted
/// there. The payload and session ids, to the first window only.
pub fn claim_tab(
    offers: &TearOffs,
    sessions: &SessionManager,
    token: &str,
    label: &str,
) -> Option<(String, Vec<String>)> {
    offers.claim(token, |ids| {
        for id in ids {
            // Gone (it ended unclaimed): its pane opens with no session.
            let _ = sessions.adopt(id, label);
        }
    })
}

/// Where the pointer is over a window a tab was dropped on (`drop_pointer`), where no window knows its
/// place on the screen: Wayland, where every window reads 0, 0 and a mouse event's screen point is the
/// dragging window's own (its surface's), so the drop's screen point matches no other window (under KWin:
/// a tab could be torn off but never dropped into another window). There the compositor tells each
/// window whether the pointer is over it: once the drag's button is let go, the window under the
/// pointer has it. `over`: this window has it; `x`, `y` in its web view (logical px); `width` the web
/// view's, so the page can scale to its own CSS px (src/tab-drag.ts `dropLanding`).
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct DropPointer {
    pub over: bool,
    pub x: f64,
    pub y: f64,
    pub width: f64,
}

#[cfg(target_os = "linux")]
pub mod linux {
    use super::DropPointer;
    use gtk::prelude::*;

    /// The pointer over `window`, as GDK has it, on Wayland; None on X11 (there the windows' places
    /// are known, and the page hit-tests the drop's screen point). On the main thread.
    pub fn drop_pointer(window: &tauri::WebviewWindow) -> Option<DropPointer> {
        let display = gtk::gdk::Display::default()?;
        if !display.type_().name().contains("Wayland") {
            return None;
        }
        let gtk_window = window.gtk_window().ok()?;
        let vbox = window.default_vbox().ok()?;
        let width = f64::from(vbox.allocated_width());
        let not_over = DropPointer {
            over: false,
            x: 0.0,
            y: 0.0,
            width,
        };
        let (Some(top), Some(pointer)) = (
            gtk_window.window(),
            display.default_seat().and_then(|s| s.pointer()),
        ) else {
            return Some(not_over);
        };
        // The surface the pointer is over (Wayland's pointer focus), and the point in it: walked up to
        // its toplevel, which must be this window's.
        let (mut under, mut x, mut y) = pointer.window_at_position_double();
        loop {
            match under {
                Some(w) if w == top => break,
                Some(w) => {
                    (x, y) = w.coords_to_parent(x, y);
                    under = w.parent();
                }
                None => return Some(not_over),
            }
        }
        // From the window's own surface to its content (a frame's shadow or border aside).
        let (x, y) = gtk_window.translate_coordinates(&vbox, x.round() as i32, y.round() as i32)?;
        Some(DropPointer {
            over: true,
            x: f64::from(x),
            y: f64::from(y),
            width,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pty::test_commands::long_running;
    use std::time::Duration;

    const LONG: Duration = Duration::from_secs(60);

    fn ids(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn an_offered_tab_is_claimed_once() {
        let offers = TearOffs::default();
        let token = offers.offer("{tab}".into(), ids(&["s1", "s2"]), LONG, |_| {});
        assert_eq!(
            offers.claim(&token, |_| {}),
            Some(("{tab}".to_string(), ids(&["s1", "s2"])))
        );
        // A second window the tab was dropped on, or the one opened for it, gets nothing.
        assert_eq!(offers.claim(&token, |_| {}), None);
    }

    #[test]
    fn a_parked_window_is_claimed_by_its_id_once() {
        let offers = TearOffs::default();
        let token = offers.offer_as(parked_token("w1"), "old".into(), ids(&["s1"]), LONG, |_| {});
        assert_eq!(token, "window:w1");
        // Parked again (the page parked, then parked once more before it went): the later one counts.
        offers.offer_as(
            parked_token("w1"),
            "new".into(),
            ids(&["s1", "s2"]),
            LONG,
            |_| {},
        );
        assert_eq!(offers.claim(&parked_token("w2"), |_| {}), None);
        assert_eq!(
            offers.claim(&parked_token("w1"), |_| {}),
            Some(("new".to_string(), ids(&["s1", "s2"])))
        );
        assert_eq!(offers.claim(&parked_token("w1"), |_| {}), None);
    }

    #[test]
    fn tokens_differ_and_name_only_their_own_tab() {
        let offers = TearOffs::default();
        let a = offers.offer("a".into(), ids(&["s1"]), LONG, |_| {});
        let b = offers.offer("b".into(), ids(&["s2"]), LONG, |_| {});
        assert_ne!(a, b);
        assert_eq!(offers.claim("no-such-token", |_| {}), None);
        assert_eq!(
            offers.claim(&b, |_| {}).map(|(p, _)| p),
            Some("b".to_string())
        );
        assert_eq!(
            offers.claim(&a, |_| {}).map(|(p, _)| p),
            Some("a".to_string())
        );
    }

    #[test]
    fn of_windows_claiming_together_one_wins() {
        let offers = std::sync::Arc::new(TearOffs::default());
        let token = offers.offer("tab".into(), ids(&["s1"]), LONG, |_| {});
        let claims: Vec<_> = (0..8)
            .map(|_| {
                let (offers, token) = (offers.clone(), token.clone());
                std::thread::spawn(move || offers.claim(&token, |_| {}).is_some())
            })
            .collect();
        let won = claims
            .into_iter()
            .map(|c| c.join().unwrap())
            .filter(|&w| w)
            .count();
        assert_eq!(won, 1);
    }

    #[test]
    fn an_offer_not_claimed_in_time_expires() {
        let offers = TearOffs::default();
        let token = offers.offer(
            "tab".into(),
            ids(&["s1"]),
            Duration::from_millis(50),
            |_| {},
        );
        std::thread::sleep(Duration::from_millis(120));
        assert_eq!(offers.claim(&token, |_| {}), None);
        assert_eq!(offers.len(), 0, "expired offers are dropped");
    }

    #[test]
    fn a_window_opened_for_the_tab_extends_the_wait_if_none_claimed_it() {
        let offers = TearOffs::default();
        let token = offers.offer(
            "tab".into(),
            ids(&["s1", "s2"]),
            Duration::from_millis(50),
            |_| {},
        );
        assert_eq!(
            offers.extend(&token, "w2", LONG, |_| {}),
            Some(ids(&["s1", "s2"]))
        );
        std::thread::sleep(Duration::from_millis(120));
        assert!(offers.claim(&token, |_| {}).is_some());
        // Claimed (a window the tab was dropped on answered late): no window is opened for it.
        let token = offers.offer("tab".into(), ids(&["s3"]), LONG, |_| {});
        offers.claim(&token, |_| {});
        assert_eq!(offers.extend(&token, "w2", LONG, |_| {}), None);
    }

    #[test]
    fn expired_offers_are_dropped_as_new_ones_come() {
        let offers = TearOffs::default();
        offers.offer(
            "old".into(),
            ids(&["s1"]),
            Duration::from_millis(10),
            |_| {},
        );
        std::thread::sleep(Duration::from_millis(40));
        offers.offer("new".into(), ids(&["s2"]), LONG, |_| {});
        assert_eq!(offers.len(), 1);
    }

    #[test]
    fn expired_offers_are_dropped_as_tabs_are_claimed_or_retargeted() {
        let offers = TearOffs::default();
        offers.offer(
            "old".into(),
            ids(&["s1"]),
            Duration::from_millis(10),
            |_| {},
        );
        let kept = offers.offer("kept".into(), ids(&["s2"]), LONG, |_| {});
        let other = offers.offer("other".into(), ids(&["s3"]), LONG, |_| {});
        std::thread::sleep(Duration::from_millis(40));
        offers.extend(&kept, "w2", LONG, |_| {});
        assert_eq!(offers.len(), 2);
        offers.offer(
            "old".into(),
            ids(&["s4"]),
            Duration::from_millis(10),
            |_| {},
        );
        std::thread::sleep(Duration::from_millis(40));
        offers.claim(&other, |_| {});
        assert_eq!(offers.len(), 1);
    }

    #[test]
    fn an_offer_goes_with_the_window_opened_for_it() {
        let offers = TearOffs::default();
        let a = offers.offer("a".into(), ids(&["s1"]), LONG, |_| {});
        let b = offers.offer("b".into(), ids(&["s2"]), LONG, |_| {});
        let c = offers.offer("c".into(), ids(&["s3"]), LONG, |_| {});
        offers.extend(&a, "w2", LONG, |_| {});
        offers.extend(&b, "w3", LONG, |_| {});
        // w2 closed, crashed or reloaded before claiming its tab.
        offers.forget_target("w2");
        assert_eq!(offers.claim(&a, |_| {}), None);
        assert!(offers.claim(&b, |_| {}).is_some());
        assert!(
            offers.claim(&c, |_| {}).is_some(),
            "an offer with no window opened for it stays"
        );
    }

    /// The sessions' own wait restarts with the offer, so a claim the offer
    /// still accepts finds them running (they were released a little earlier,
    /// before the tab was serialized).
    #[test]
    fn a_claim_just_before_the_offer_s_deadline_gets_live_sessions() {
        let _serial = crate::session::SPAWN_SERIAL
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let m = SessionManager::new();
        let (mut session, reader) = crate::pty::spawn(long_running(), 24, 80).expect("spawn");
        session.pending_reader = Some(reader);
        session.owner = crate::session::Owner::new("w1");
        m.insert("a".into(), session);
        let offers = TearOffs::default();
        // The claim lands 250 ms past the release's wait and 500 ms before the offer's: margins a
        // loaded machine's sleeps (a CI runner's) do not overshoot.
        let wait = Duration::from_millis(1500);

        m.release("a", None, wait).unwrap();
        std::thread::sleep(Duration::from_millis(750)); // serializing the tab
        let token = offer_tab(&offers, &m, "tab".into(), ids(&["a"]), wait);
        std::thread::sleep(Duration::from_millis(1000)); // past the first release's wait, within the offer's
        let claimed = claim_tab(&offers, &m, &token, "w2");
        assert_eq!(claimed, Some(("tab".to_string(), ids(&["a"]))));
        assert!(
            m.with_session("a", |_| ()).is_ok(),
            "the claimed tab's session had ended"
        );
        m.kill_all();
    }
}
