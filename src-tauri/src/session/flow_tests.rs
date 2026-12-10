use super::*;

type Got = Arc<Mutex<Vec<Out>>>;

fn collect() -> (Owner, Got) {
    let got: Got = Arc::new(Mutex::new(Vec::new()));
    let to = got.clone();
    let owner = Owner::new("w1");
    owner.attach(Arc::new(move |o: Out| to.lock().unwrap().push(o)), 1);
    (owner, got)
}

fn sent(got: &Got) -> usize {
    got.lock()
        .unwrap()
        .iter()
        .map(|o| if let Out::Data(d) = o { d.len() } else { 0 })
        .sum()
}

fn bytes(got: &Got) -> Vec<u8> {
    got.lock()
        .unwrap()
        .iter()
        .flat_map(|o| {
            if let Out::Data(d) = o {
                d.clone()
            } else {
                Vec::new()
            }
        })
        .collect()
}

/// A page that crashed (checkpoint.rs): the one that comes back is given its checkpoint's buffer and
/// then, from the session, everything after the checkpoint: what the crashed page was sent and may
/// never have shown, and what came while no page read it, in order, nothing twice.
#[test]
fn a_crashed_page_s_successor_gets_the_output_since_its_checkpoint() {
    let (owner, got) = collect();
    owner.send(Out::Data(b"abc".to_vec()));
    owner.send(Out::Data(b"def".to_vec()));
    // The page had parsed four bytes of its channel when it serialized its buffer.
    let at = owner.offset_of(1, 4).unwrap();
    assert_eq!(at, 4);
    owner.checkpointed(at);
    owner.send(Out::Data(b"gh".to_vec()));
    owner.hold();
    owner.send(Out::Data(b"ij".to_vec()));
    assert_eq!(owner.rewind(at), 0);
    let got2: Got = Arc::new(Mutex::new(Vec::new()));
    let to = got2.clone();
    owner.adopt("w1");
    owner.attach(Arc::new(move |o: Out| to.lock().unwrap().push(o)), 2);
    owner.flush();
    assert_eq!(bytes(&got2), b"efghij");
    assert_eq!(bytes(&got), b"abcdefgh");
    // Its channel's place counts from what it was given: a checkpoint there is still exact.
    assert_eq!(owner.offset_of(2, 6), Some(14));
    assert_eq!(owner.offset_of(9, 0), None, "a channel never attached");
    assert_eq!(owner.offset_of(2, 7), None, "more parsed than was sent");
}

/// Past `TAIL_LIMIT` the oldest output kept goes, and the replay says how much is missing.
#[test]
fn a_replay_past_what_was_kept_says_what_was_lost() {
    let (owner, got) = collect();
    owner.checkpointed(0);
    for _ in 0..5 {
        owner.send(Out::Data(vec![b'x'; 1 << 20]));
        owner.flow().ack(1, 1 << 20);
    }
    let _ = got;
    owner.hold();
    let lost = owner.rewind(0);
    assert_eq!(lost, (5 << 20) - TAIL_LIMIT as u64);
    let got2: Got = Arc::new(Mutex::new(Vec::new()));
    let to = got2.clone();
    owner.adopt("w1");
    owner.attach(Arc::new(move |o: Out| to.lock().unwrap().push(o)), 2);
    owner.flush();
    let replay = bytes(&got2);
    let marker = format!("[{lost} bytes of output lost while the page came back]");
    assert!(String::from_utf8_lossy(&replay[..80]).contains(&marker));
    assert_eq!(replay.iter().filter(|b| **b == b'x').count(), TAIL_LIMIT);
}

/// Output past `TAIL_ASK` since the last checkpoint asks the window for another, once; a
/// checkpoint lets it ask again.
#[test]
fn a_growing_tail_asks_for_a_checkpoint_once() {
    let (owner, got) = collect();
    let asks = |got: &Got| {
        got.lock()
            .unwrap()
            .iter()
            .filter(|o| **o == Out::Checkpoint)
            .count()
    };
    owner.send(Out::Data(vec![0; TAIL_ASK as usize - 1]));
    owner.flow().ack(1, TAIL_ASK as usize - 1);
    assert_eq!(asks(&got), 0);
    owner.send(Out::Data(vec![0; 10]));
    owner.flow().ack(1, 10);
    owner.send(Out::Data(vec![0; 10]));
    assert_eq!(asks(&got), 1);
    owner.flow().ack(1, 10);
    let at = owner.offset_of(1, TAIL_ASK + 19).unwrap();
    owner.checkpointed(at);
    owner.send(Out::Data(vec![0; TAIL_ASK as usize]));
    assert_eq!(asks(&got), 2);
}

/// Output held while a tab moves counts too; the window that takes the
/// session starts afresh with its own channel: what the old window never
/// acknowledged is forgotten, and its late acknowledgments are ignored.
#[test]
fn a_new_window_s_channel_starts_with_what_was_held() {
    let (owner, got) = collect();
    owner.send(Out::Data(vec![1; 1000]));
    owner.hold();
    owner.send(Out::Data(vec![2; 300]));
    assert_eq!(owner.flow().unacked(), 1300);
    let got2: Got = Arc::new(Mutex::new(Vec::new()));
    let to = got2.clone();
    owner.adopt("w2");
    owner.attach(Arc::new(move |o: Out| to.lock().unwrap().push(o)), 2);
    assert_eq!(owner.flow().unacked(), 300, "only what is held counts");
    owner.flush();
    assert_eq!(*got2.lock().unwrap(), vec![Out::Data(vec![2; 300])]);
    owner.flow().ack(1, 1000);
    assert_eq!(
        owner.flow().unacked(),
        300,
        "an old window's acknowledgment counted"
    );
    owner.flow().ack(2, 300);
    assert_eq!(owner.flow().unacked(), 0);
    assert_eq!(sent(&got), 1000);
}

/// With `MESSAGE_HIGH_WATER` messages unacknowledged, output is kept, in order, and goes as one
/// message once the window has acknowledged a whole one (on Windows a message is a post to the main
/// thread's queue, which a flood of small reads filled: see `flow`).
#[test]
fn past_the_message_watermark_output_goes_as_one_message_at_the_next_ack() {
    use crate::flow::MESSAGE_HIGH_WATER;
    let (owner, got) = collect();
    for _ in 0..MESSAGE_HIGH_WATER {
        owner.send(Out::Data(vec![1; 10]));
    }
    owner.send(Out::Data(vec![2; 10]));
    owner.send(Out::Data(vec![3; 10]));
    assert_eq!(got.lock().unwrap().len(), MESSAGE_HIGH_WATER, "kept");
    assert_eq!(owner.flow().unacked(), 10 * (MESSAGE_HIGH_WATER + 2));
    owner.ack(1, 9);
    assert_eq!(
        got.lock().unwrap().len(),
        MESSAGE_HIGH_WATER,
        "no whole message acknowledged"
    );
    owner.ack(1, 1);
    let got = got.lock().unwrap();
    assert_eq!(got.len(), MESSAGE_HIGH_WATER + 1);
    assert_eq!(
        got.last(),
        Some(&Out::Data([vec![2; 10], vec![3; 10]].concat()))
    );
}

/// Kept output goes before any other message (the exit, the hold's mark), so the order holds.
#[test]
fn kept_output_goes_before_the_exit_and_the_hold() {
    use crate::flow::MESSAGE_HIGH_WATER;
    for last in [Out::Exit(Some(0)), Out::Held] {
        let (owner, got) = collect();
        for _ in 0..MESSAGE_HIGH_WATER + 1 {
            owner.send(Out::Data(vec![1; 10]));
        }
        if last == Out::Held {
            owner.hold();
        } else {
            owner.send(last.clone());
        }
        let got = got.lock().unwrap();
        assert_eq!(got[MESSAGE_HIGH_WATER], Out::Data(vec![1; 10]));
        assert_eq!(got[MESSAGE_HIGH_WATER + 1], last);
    }
}

/// The bytes a window is sent: output raw, one copy, nothing more.
#[test]
fn output_goes_to_the_window_as_raw_bytes() {
    use tauri::ipc::InvokeResponseBody;
    assert!(
        matches!(pty::channel_message(Out::Data(b"hi".to_vec())), InvokeResponseBody::Raw(d) if d == b"hi")
    );
    let json = |out| match pty::channel_message(out) {
        InvokeResponseBody::Json(j) => serde_json::from_str::<serde_json::Value>(&j).unwrap(),
        other => panic!("not JSON: {other:?}"),
    };
    assert_eq!(json(Out::Held), serde_json::json!({ "held": true }));
    assert_eq!(json(Out::Exit(Some(3))), serde_json::json!({ "exit": 3 }));
    assert_eq!(json(Out::Exit(None)), serde_json::json!({ "exit": null }));
    assert_eq!(
        json(Out::Foreground(7, true)),
        serde_json::json!({ "foreground": 7, "shell": true })
    );
}
