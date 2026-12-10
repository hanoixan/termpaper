//! A window's last checkpoint, for a page that crashes: what a park would carry (every tab, each pane's
//! buffer; src/tab-manager.ts `checkpointWindow`), taken now and then while the page runs, with each
//! session's place in its output at that moment. Each session keeps the output it has sent since
//! (`session::TAIL_LIMIT`). When the page comes back from a crash, which could not park, the window is
//! parked from its checkpoint (`park_crashed`): its sessions held, the output since the checkpoint put
//! back before what they hold (`Owner::rewind`), and the checkpoint offered under the window's id, as a
//! park offers it. The page that comes back takes it as it takes a parked window: its shells run on.

use std::collections::HashMap;
use std::sync::Mutex;

use crate::session::SessionManager;
use crate::tear_off::{self, TearOffs};

struct Checkpoint {
    window_id: String,
    payload: String,
    /// Each live session's place in its output at the checkpoint.
    offsets: Vec<(String, u64)>,
}

/// Each window's last checkpoint, by window label.
#[derive(Default)]
pub struct Checkpoints(Mutex<HashMap<String, Checkpoint>>);

/// Where a pane's page was in its session's output when it serialized the pane's buffer: the channel
/// (`epoch`) and the bytes of it parsed.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PanePlace {
    pub session_id: String,
    pub epoch: u64,
    pub parsed: u64,
}

impl Checkpoints {
    /// Window `label` (window session `window_id`) checkpointed: `payload` (a parked window's) with
    /// each live session at `places`. A session whose place cannot be told (a channel no longer
    /// known) is left out: should the page crash, it has no pane to come back to and ends.
    pub fn put(
        &self,
        sessions: &SessionManager,
        label: &str,
        window_id: &str,
        payload: String,
        places: &[PanePlace],
    ) {
        let mut offsets = Vec::new();
        for place in places {
            let Some(owner) = sessions.owner(&place.session_id) else {
                continue;
            };
            let Some(offset) = owner.offset_of(place.epoch, place.parsed) else {
                continue;
            };
            owner.checkpointed(offset);
            offsets.push((place.session_id.clone(), offset));
        }
        crate::session::lock(&self.0).insert(
            label.to_string(),
            Checkpoint {
                window_id: window_id.to_string(),
                payload,
                offsets,
            },
        );
    }

    /// Window `label` closed: its checkpoint goes.
    pub fn forget(&self, label: &str) {
        crate::session::lock(&self.0).remove(label);
    }

    /// Window `label`'s page came back after a crash (it did not park): the window parked from its
    /// last checkpoint, for the page to take. Only sessions still the window's and running count; the
    /// others of the window end as before (`close_owned_by`). The sessions parked; none if it had no
    /// checkpoint, or it parked itself (a recycle: its own park stands).
    pub fn park_crashed(
        &self,
        offers: &TearOffs,
        sessions: &SessionManager,
        label: &str,
    ) -> Vec<String> {
        let Some(checkpoint) = crate::session::lock(&self.0).remove(label) else {
            return Vec::new();
        };
        if offers.has(&tear_off::parked_token(&checkpoint.window_id)) {
            return Vec::new();
        }
        let mut parked = Vec::new();
        for (id, offset) in &checkpoint.offsets {
            if !sessions.owned_by(id, label) {
                continue;
            }
            if sessions.release(id, None, tear_off::PARKED_WAIT).is_err() {
                continue;
            }
            if let Some(owner) = sessions.owner(id) {
                let lost = owner.rewind(*offset);
                if lost > 0 {
                    crate::applog::warn(&format!(
                        "session {id}: {lost} bytes of output since its window's checkpoint were not kept"
                    ));
                }
            }
            parked.push(id.clone());
        }
        tear_off::park_window(
            offers,
            sessions,
            &checkpoint.window_id,
            checkpoint.payload,
            parked.clone(),
            tear_off::PARKED_WAIT,
        );
        parked
    }
}
