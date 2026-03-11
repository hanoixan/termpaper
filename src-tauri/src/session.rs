use crate::pty::PtySession;
use std::collections::HashMap;
use std::sync::Mutex;

pub struct SessionManager {
    sessions: Mutex<HashMap<String, PtySession>>,
}

impl SessionManager {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub fn insert(&self, id: String, session: PtySession) {
        self.sessions.lock().unwrap().insert(id, session);
    }

    pub fn remove(&self, id: &str) -> Option<PtySession> {
        self.sessions.lock().unwrap().remove(id)
    }

    pub fn with_session<F, R>(&self, id: &str, f: F) -> Result<R, String>
    where
        F: FnOnce(&mut PtySession) -> R,
    {
        let mut sessions = self.sessions.lock().unwrap();
        match sessions.get_mut(id) {
            Some(session) => Ok(f(session)),
            None => Err(format!("Session not found: {}", id)),
        }
    }

    pub fn kill_all(&self) {
        let mut sessions = self.sessions.lock().unwrap();
        for (_id, mut session) in sessions.drain() {
            let _ = session.child.kill();
        }
    }
}
