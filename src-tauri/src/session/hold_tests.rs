use super::*;

type Got = Arc<Mutex<Vec<(Option<String>, Out)>>>;

/// The channel of window `label`: what it gets goes to `got`, marked with it.
fn channel(got: &Got, label: &str) -> Emit {
    let (got, label) = (got.clone(), label.to_string());
    Arc::new(move |o: Out| got.lock().unwrap().push((Some(label.clone()), o)))
}

/// An owner of window `label` whose output is collected.
fn collect(label: &str) -> (Owner, Got) {
    let got: Got = Arc::new(Mutex::new(Vec::new()));
    let owner = Owner::new(label);
    owner.attach(channel(&got, label), 1);
    (owner, got)
}

fn data(bytes: &[u8]) -> Out {
    Out::Data(bytes.to_vec())
}

/// What reached a window, past the hold's mark (see the test of the mark).
fn outs(got: &Got) -> Vec<Out> {
    got.lock()
        .unwrap()
        .iter()
        .map(|(_, o)| o.clone())
        .filter(|o| *o != Out::Held)
        .collect()
}

#[test]
fn output_goes_straight_to_the_window_unless_held() {
    let (owner, got) = collect("w1");
    assert!(owner.send(data(b"a")));
    assert_eq!(
        *got.lock().unwrap(),
        vec![(Some("w1".to_string()), data(b"a"))]
    );
}

#[test]
fn held_output_is_flushed_in_order_before_live_output() {
    let (owner, got) = collect("w1");
    owner.hold();
    assert!(!owner.send(data(b"a")));
    assert!(!owner.send(data(b"b")));
    assert!(outs(&got).is_empty());
    owner.adopt("w2");
    owner.attach(channel(&got, "w2"), 2);
    assert!(!owner.flush(), "no exit was held");
    assert!(owner.send(data(b"c")));
    assert!(got
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, o)| *o != Out::Held)
        .all(|(l, _)| l.as_deref() == Some("w2")));
    assert_eq!(
        outs(&got),
        vec![data(b"ab"), data(b"c")],
        "a held run goes as one message"
    );
}

/// The old window learns, in order, where its output stops: everything
/// sent before the hold arrives before the mark, everything after is held.
#[test]
fn holding_marks_the_end_of_the_old_window_s_output_after_all_sent_before() {
    let (owner, got) = collect("w1");
    owner.send(data(b"a"));
    owner.send(data(b"b"));
    owner.hold();
    owner.send(data(b"c"));
    // Released again (a window opened for the tab): no second mark.
    owner.hold();
    assert_eq!(
        *got.lock().unwrap(),
        vec![
            (Some("w1".to_string()), data(b"a")),
            (Some("w1".to_string()), data(b"b")),
            (Some("w1".to_string()), Out::Held),
        ]
    );
    owner.adopt("w2");
    owner.attach(channel(&got, "w2"), 2);
    owner.flush();
    assert_eq!(
        got.lock().unwrap().last(),
        Some(&(Some("w2".to_string()), data(b"c")))
    );
}

/// RFC 6.6: a new foreground process group reaches the pane before the
/// program's first output, moving or not.
#[test]
fn a_foreground_change_is_held_and_flushed_in_its_place() {
    let (owner, got) = collect("w1");
    owner.hold();
    owner.send(data(b"$ "));
    owner.send(Out::Foreground(42, false));
    owner.send(data(b"\x1b]1533;sc\x07"));
    assert!(
        outs(&got).is_empty(),
        "a foreground change overtook the hold"
    );
    owner.adopt("w2");
    owner.flush();
    assert_eq!(
        outs(&got),
        vec![
            data(b"$ "),
            Out::Foreground(42, false),
            data(b"\x1b]1533;sc\x07")
        ]
    );
}

#[test]
fn an_exit_while_held_comes_after_the_flushed_output() {
    let (owner, got) = collect("w1");
    owner.hold();
    owner.send(data(b"bye"));
    assert!(!owner.send(Out::Exit(Some(0))));
    assert!(outs(&got).is_empty());
    assert!(owner.flush(), "the exit was delivered");
    assert_eq!(outs(&got), vec![data(b"bye"), Out::Exit(Some(0))]);
}

#[test]
fn held_output_is_bounded_dropping_the_oldest_with_a_marker() {
    let (owner, got) = collect("w1");
    owner.hold();
    let chunk = 8192;
    let chunks = HOLD_LIMIT / chunk + 50;
    for i in 0..chunks {
        owner.send(Out::Data(vec![(i % 251) as u8; chunk]));
    }
    owner.send(Out::Exit(None));
    owner.flush();
    let got = outs(&got);
    let Out::Data(marker) = &got[0] else {
        panic!("no marker first")
    };
    let marker = String::from_utf8_lossy(marker).to_string();
    assert!(
        marker.contains(&format!("{} bytes", 50 * chunk)),
        "{marker}"
    );
    let kept: usize = got[1..]
        .iter()
        .map(|o| if let Out::Data(d) = o { d.len() } else { 0 })
        .sum();
    assert!(kept <= HOLD_LIMIT, "{kept} bytes kept");
    assert_eq!(kept, (chunks - 50) * chunk);
    // The newest output is kept, and the exit is never dropped.
    let Out::Data(newest) = &got[got.len() - 2] else {
        panic!("no output before the exit")
    };
    assert!(newest.ends_with(&vec![((chunks - 1) % 251) as u8; chunk]));
    assert_eq!(got.last(), Some(&Out::Exit(None)));
    // Held output goes in messages of HELD_MESSAGE_LIMIT at most, not one a read.
    // (one more where the oldest was cut).
    assert!(
        got.len() - 2 <= HOLD_LIMIT.div_ceil(HELD_MESSAGE_LIMIT) + 1,
        "{} messages",
        got.len() - 2
    );
    // The new channel counts what it was sent, the marker too.
    assert_eq!(owner.flow().unacked(), kept + marker.len());
}
