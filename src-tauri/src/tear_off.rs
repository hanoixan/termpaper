//! What a torn-off tab takes to the window that adopts it (its layout, each
//! pane's history, content, consent and exit), held here under a one-time
//! token rather than in storage the windows share.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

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
    pub fn offer(&self, payload: String, sessions: Vec<String>, within: Duration) -> String {
        let token = uuid::Uuid::new_v4().to_string();
        let mut offers = self.locked();
        offers.insert(token.clone(), Offer { payload, sessions, until: Instant::now() + within, target: None });
        token
    }

    /// The tab and its sessions, to the first window that asks in time; nothing
    /// to later ones. `take` (adopting the sessions) runs before any other
    /// claim or `extend` of the token can.
    pub fn claim(&self, token: &str, take: impl FnOnce(&[String])) -> Option<(String, Vec<String>)> {
        let offer = self.locked().remove(token)?;
        take(&offer.sessions);
        Some((offer.payload, offer.sessions))
    }

    /// Window `target` is to be opened for the tab: it may take `within` to claim it.
    /// The tab's sessions, or None if it was claimed (or expired) meanwhile.
    /// `retarget` (releasing the sessions to that window) runs before any
    /// claim of the token can.
    pub fn extend(&self, token: &str, target: &str, within: Duration, retarget: impl FnOnce(&[String])) -> Option<Vec<String>> {
        let mut offers = self.locked();
        let offer = offers.get_mut(token)?;
        offer.until = Instant::now() + within;
        offer.target = Some(target.to_string());
        retarget(&offer.sessions);
        Some(offer.sessions.clone())
    }

    /// Window `label`, opened for a tab, closed or reloaded before claiming it: its offer goes.
    pub fn forget_target(&self, label: &str) {
        self.locked().retain(|_, o| o.target.as_deref() != Some(label));
    }

    /// The offers, the expired ones dropped.
    fn locked(&self) -> std::sync::MutexGuard<'_, HashMap<String, Offer>> {
        let mut offers = self.0.lock().unwrap();
        let now = Instant::now();
        offers.retain(|_, o| o.until > now);
        offers
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.0.lock().unwrap().len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    const LONG: Duration = Duration::from_secs(60);

    fn ids(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn an_offered_tab_is_claimed_once() {
        let offers = TearOffs::default();
        let token = offers.offer("{tab}".into(), ids(&["s1", "s2"]), LONG);
        assert_eq!(offers.claim(&token, |_| {}), Some(("{tab}".to_string(), ids(&["s1", "s2"]))));
        // A second window the tab was dropped on, or the one opened for it, gets nothing.
        assert_eq!(offers.claim(&token, |_| {}), None);
    }

    #[test]
    fn tokens_differ_and_name_only_their_own_tab() {
        let offers = TearOffs::default();
        let a = offers.offer("a".into(), ids(&["s1"]), LONG);
        let b = offers.offer("b".into(), ids(&["s2"]), LONG);
        assert_ne!(a, b);
        assert_eq!(offers.claim("no-such-token", |_| {}), None);
        assert_eq!(offers.claim(&b, |_| {}).map(|(p, _)| p), Some("b".to_string()));
        assert_eq!(offers.claim(&a, |_| {}).map(|(p, _)| p), Some("a".to_string()));
    }

    #[test]
    fn of_windows_claiming_together_one_wins() {
        let offers = std::sync::Arc::new(TearOffs::default());
        let token = offers.offer("tab".into(), ids(&["s1"]), LONG);
        let claims: Vec<_> = (0..8)
            .map(|_| {
                let (offers, token) = (offers.clone(), token.clone());
                std::thread::spawn(move || offers.claim(&token, |_| {}).is_some())
            })
            .collect();
        let won = claims.into_iter().map(|c| c.join().unwrap()).filter(|&w| w).count();
        assert_eq!(won, 1);
    }

    #[test]
    fn an_offer_not_claimed_in_time_expires() {
        let offers = TearOffs::default();
        let token = offers.offer("tab".into(), ids(&["s1"]), Duration::from_millis(50));
        std::thread::sleep(Duration::from_millis(120));
        assert_eq!(offers.claim(&token, |_| {}), None);
        assert_eq!(offers.len(), 0, "expired offers are dropped");
    }

    #[test]
    fn a_window_opened_for_the_tab_extends_the_wait_if_none_claimed_it() {
        let offers = TearOffs::default();
        let token = offers.offer("tab".into(), ids(&["s1", "s2"]), Duration::from_millis(50));
        assert_eq!(offers.extend(&token, "w2", LONG, |_| {}), Some(ids(&["s1", "s2"])));
        std::thread::sleep(Duration::from_millis(120));
        assert!(offers.claim(&token, |_| {}).is_some());
        // Claimed (a window the tab was dropped on answered late): no window is opened for it.
        let token = offers.offer("tab".into(), ids(&["s3"]), LONG);
        offers.claim(&token, |_| {});
        assert_eq!(offers.extend(&token, "w2", LONG, |_| {}), None);
    }

    #[test]
    fn expired_offers_are_dropped_as_new_ones_come() {
        let offers = TearOffs::default();
        offers.offer("old".into(), ids(&["s1"]), Duration::from_millis(10));
        std::thread::sleep(Duration::from_millis(40));
        offers.offer("new".into(), ids(&["s2"]), LONG);
        assert_eq!(offers.len(), 1);
    }

    #[test]
    fn expired_offers_are_dropped_as_tabs_are_claimed_or_retargeted() {
        let offers = TearOffs::default();
        offers.offer("old".into(), ids(&["s1"]), Duration::from_millis(10));
        let kept = offers.offer("kept".into(), ids(&["s2"]), LONG);
        let other = offers.offer("other".into(), ids(&["s3"]), LONG);
        std::thread::sleep(Duration::from_millis(40));
        offers.extend(&kept, "w2", LONG, |_| {});
        assert_eq!(offers.len(), 2);
        offers.offer("old".into(), ids(&["s4"]), Duration::from_millis(10));
        std::thread::sleep(Duration::from_millis(40));
        offers.claim(&other, |_| {});
        assert_eq!(offers.len(), 1);
    }

    #[test]
    fn an_offer_goes_with_the_window_opened_for_it() {
        let offers = TearOffs::default();
        let a = offers.offer("a".into(), ids(&["s1"]), LONG);
        let b = offers.offer("b".into(), ids(&["s2"]), LONG);
        let c = offers.offer("c".into(), ids(&["s3"]), LONG);
        offers.extend(&a, "w2", LONG, |_| {});
        offers.extend(&b, "w3", LONG, |_| {});
        // w2 closed, crashed or reloaded before claiming its tab.
        offers.forget_target("w2");
        assert_eq!(offers.claim(&a, |_| {}), None);
        assert!(offers.claim(&b, |_| {}).is_some());
        assert!(offers.claim(&c, |_| {}).is_some(), "an offer with no window opened for it stays");
    }
}
