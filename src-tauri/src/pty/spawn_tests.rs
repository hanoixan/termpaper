use super::*;
use std::time::{Duration, Instant};

#[test]
fn concurrent_spawns_each_find_their_own_console_host() {
    let _serial = crate::session::SPAWN_SERIAL
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let t0 = Instant::now();
    let spawns: Vec<_> = (0..6)
        .map(|_| {
            std::thread::spawn(|| {
                spawn(test_commands::long_running_direct(), 24, 80)
                    .expect("spawn")
                    .0
            })
        })
        .collect();
    let sessions: Vec<PtySession> = spawns.into_iter().map(|s| s.join().unwrap()).collect();
    let took = t0.elapsed();
    let hosts: Vec<u32> = sessions
        .iter()
        .map(|s| s.host.as_ref().expect("no console host found").pid)
        .collect();
    let mut distinct = hosts.clone();
    distinct.sort();
    distinct.dedup();
    assert_eq!(
        distinct.len(),
        hosts.len(),
        "two spawns found the same host: {hosts:?}"
    );
    // Well within ConPTY's ~1 s wait for its first query to be answered.
    assert!(took < Duration::from_millis(800), "6 spawns took {took:?}");

    // Each found its own: the host goes when its session does, and the others stay.
    for (i, mut session) in sessions.into_iter().enumerate() {
        // Killed and reaped (the child itself, no shell between), before its host is looked for.
        if let Some(mut child) = session.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        session.killer.kill();
        drop(session);
        let deadline = Instant::now() + Duration::from_secs(20); // slow under a loaded test run
        while crate::conpty_host::child_hosts()
            .iter()
            .any(|h| h.pid == hosts[i])
        {
            assert!(
                Instant::now() < deadline,
                "host {} of session {i} stayed; hosts now: {:?}",
                hosts[i],
                crate::conpty_host::child_hosts()
                    .iter()
                    .map(|h| h.pid)
                    .collect::<Vec<_>>()
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        let running: Vec<u32> = crate::conpty_host::child_hosts()
            .iter()
            .map(|h| h.pid)
            .collect();
        assert!(
            hosts[i + 1..].iter().all(|h| running.contains(h)),
            "another session's host went with session {i}"
        );
    }
}
