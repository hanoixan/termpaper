//! The dev harness's background checks: two windows' pages compared, a background's render, drag,
//! truth and match against the system's own snapshots.

use super::*;

/// Two windows' background pages read alike: `background.stats` asked of each window in `windows`
/// (the rest of `params` its params), and the `fields` (dotted paths into its answer) set side by side:
/// `same` when each is equal in both, and with `want` (true or false) `matches` when that is what came.
/// With `attempts` (at most 10), read again (300 ms apart) until it matches: for a reading that moves
/// on now and then (the onsets of a stretch of time), which two windows asked one after the other can
/// straddle.
pub(super) fn background_compare(
    app: &tauri::AppHandle,
    params: &Value,
) -> Result<Value, RpcError> {
    let attempts = params["attempts"].as_u64().unwrap_or(1).clamp(1, 10);
    let mut answer = background_compare_once(app, params)?;
    for _ in 1..attempts {
        if answer["matches"] == json!(true) {
            break;
        }
        std::thread::sleep(Duration::from_millis(300));
        answer = background_compare_once(app, params)?;
    }
    Ok(answer)
}

pub(super) fn background_compare_once(
    app: &tauri::AppHandle,
    params: &Value,
) -> Result<Value, RpcError> {
    let labels: Vec<&str> = params["windows"]
        .as_array()
        .map(|w| w.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    if labels.len() != 2 {
        return Err(RpcError::failed("give two windows"));
    }
    let fields: Vec<&str> = params["fields"]
        .as_array()
        .map(|f| f.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let mut each = Vec::new();
    for label in &labels {
        let mut asked = params.clone();
        asked["window"] = json!(label);
        if let Some(o) = asked.as_object_mut() {
            o.remove("windows");
            o.remove("fields");
            o.remove("want");
            o.remove("attempts");
        }
        each.push(ask_page(app, "background.stats", asked)?);
    }
    let at = |v: &Value, path: &str| path.split('.').fold(v.clone(), |v, k| v[k].clone());
    let values: Vec<Value> = fields
        .iter()
        .map(|f| json!({ "field": f, "values": [at(&each[0], f), at(&each[1], f)] }))
        .collect();
    // A field named in `near` (with a tolerance) is a list of numbers, each within it of the other's.
    let near = params["near"].as_object();
    let same = fields.iter().all(|f| {
        let (a, b) = (at(&each[0], f), at(&each[1], f));
        match near.and_then(|n| n.get(*f)).and_then(Value::as_f64) {
            Some(tolerance) => match (a.as_array(), b.as_array()) {
                (Some(x), Some(y)) if x.len() == y.len() && !x.is_empty() => {
                    x.iter()
                        .zip(y)
                        .all(|(p, q)| match (p.as_f64(), q.as_f64()) {
                            (Some(p), Some(q)) => (p - q).abs() <= tolerance,
                            _ => false,
                        })
                }
                _ => false,
            },
            None => !a.is_null() && a == b,
        }
    });
    // A field named in `apart` (`{"by": d, "count": n}`) is a list of numbers of which at least `n`
    // differ from the other window's by more than `d`: two pictures clearly different.
    let mut differing = serde_json::Map::new();
    let apart = params["apart"].as_object().is_none_or(|want| {
        want.iter().all(|(f, spec)| {
            let by = spec["by"].as_f64().unwrap_or(0.0);
            let count = spec["count"].as_u64().unwrap_or(1);
            let (a, b) = (at(&each[0], f), at(&each[1], f));
            let n = match (a.as_array(), b.as_array()) {
                (Some(x), Some(y)) if x.len() == y.len() => x
                    .iter()
                    .zip(y)
                    .filter(|(p, q)| match (p.as_f64(), q.as_f64()) {
                        (Some(p), Some(q)) => (p - q).abs() > by,
                        _ => false,
                    })
                    .count() as u64,
                _ => 0,
            };
            differing.insert(f.clone(), json!(n));
            n >= count
        })
    });
    let matches = params["want"].as_bool().is_none_or(|w| w == same) && apart;
    Ok(
        json!({ "matches": matches, "same": same, "apart": apart, "differing": differing, "fields": values }),
    )
}

/// Whether the window's background webpage is what is drawn behind its panes: the page (the dev
/// harness's `background.points`) names points over its panes where they draw nothing of their own and
/// the color its page paints there, and the window's snapshot (`shoot`) is read at each. `matched`:
/// every point within 24 of that color in each channel, in a snapshot taken within RENDER_WAIT (a
/// terminal's drawing follows its change a few frames later: `tries` says how many were taken).
pub(super) fn background_render(app: &tauri::AppHandle, params: Value) -> Result<Value, RpcError> {
    const RENDER_WAIT: Duration = Duration::from_secs(3);
    let asked = ask_page(app, "background.points", params.clone())?;
    let window = window_of(app, &params)?;
    let started = Instant::now();
    let mut tries = 0;
    loop {
        tries += 1;
        let turn = app
            .state::<crate::capture::Windows>()
            .of(window.label())
            .capture
            .clone();
        let png = shoot(window.clone(), turn)?;
        let (matched, seen, size) = render_seen(&asked, &png)?;
        if matched || started.elapsed() > RENDER_WAIT {
            return Ok(
                json!({ "matched": matched, "seen": seen, "snapshot": size, "tries": tries, "page": asked }),
            );
        }
        std::thread::sleep(Duration::from_millis(300));
    }
}

/// The shift, in screen px, that best lays the columns `seen` on `reference` (each within a px), and how
/// many it lays; None for fewer than three.
pub(super) fn column_shift(reference: &[i32], seen: &[i32]) -> Option<(i32, usize)> {
    let mut best: Option<(i32, usize)> = None;
    for s in -160..=160 {
        let n = seen
            .iter()
            .filter(|c| reference.iter().any(|r| (**c - s - r).abs() <= 1))
            .count();
        if best.is_none_or(|(_, m)| n > m) {
            best = Some((s, n));
        }
    }
    best.filter(|(_, n)| *n >= 3)
}

/// Now, in ms since 1970: the page's clock (`Date.now()`) too.
pub(super) fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0.0, |d| d.as_secs_f64() * 1000.0)
}

/// How far a window's screen space picture trails (or runs ahead of) the window while it is dragged.
/// The page traces its frames (src/dev-harness/background.ts `background.trace`; `follow`: the page's
/// shared place read in each frame or only the place heard). A drag starts as the platform says one does (Windows: the move
/// loop's WM_ENTERSIZEMOVE, sent to the window), the window is moved by `dx` logical px in `steps`
/// steps `intervalMs` apart (or with `unsynced` 7 to 13 ms apart, unsynced with the display; never
/// activated), with one step of `jump` px instead at step `jumpAt`;
/// the drag ends, and with `snap` the window jumps by that many px at once after it (a snap at the
/// drop). Each step's place is the system's (`os_inner`), on one clock with the page's.
///
/// What reached the screen (Windows): rows across the window's panes are read off the screen before
/// the drag, then over and over on a thread of their own all through it (a few ms apart, wherever the
/// window then is); in each, the screen-space image's white grid lines, which stay put on the screen
/// when the picture keeps up, are laid on those before (`column_shift`): how far the picture moved with
/// the window (CSS px, along the move; negative: it ran ahead). `trailPx`: the mean over the drag's
/// readings (a picture a frame late shows moved for part of each step: the mean is its time-averaged
/// trail), `aheadPx` the furthest ahead of any; `jumpAheadPx` and `snapAheadPx` the furthest ahead from a
/// frame (17 ms) to 100 ms after the jump and the snap; `stepJitterPx` the mean change from one reading
/// to the next (the stutter) and `jitterPx` the readings' standard deviation.
pub(super) fn background_drag(app: &tauri::AppHandle, params: Value) -> Result<Value, RpcError> {
    let window = window_of(app, &params)?;
    let steps = params["steps"].as_u64().unwrap_or(30).clamp(2, 200);
    let interval = Duration::from_millis(params["intervalMs"].as_u64().unwrap_or(16).clamp(4, 200));
    let dx = params["dx"].as_f64().unwrap_or(8.0);
    let jump_at = params["jumpAt"].as_u64();
    let jump = params["jump"].as_f64().unwrap_or(400.0);
    let snap = params["snap"].as_f64();
    let label = window.label().to_string();
    let size = window
        .inner_size()
        .map_err(|e| RpcError::failed(e.to_string()))?;
    let (w, h) = (f64::from(size.width), f64::from(size.height));
    // The rows read off the screen: across the panes' lower part (no text there), in screen px: from,
    // to, and the rows.
    let block = move |inner: (f64, f64)| {
        let y = (inner.1 + h * 0.7) as i32;
        (
            (inner.0 + w * 0.08) as i32,
            (inner.0 + w * 0.92) as i32,
            [y, y + 6, y + 12],
        )
    };
    let read_screen = move |inner: (f64, f64)| -> Option<Vec<i32>> {
        let (x0, x1, rows) = block(inner);
        crate::screen_space::white_columns(x0, x1, &rows)
    };
    // `reader`: "dxgi" reads the screen from DXGI's duplication where it can be had, else by GDI (the
    // default, screen_space.rs `dxgi_reads` says why).
    crate::screen_space::dxgi_reads(params["reader"].as_str() == Some("dxgi"));
    // The screen's reader made ready while the page starts its trace (DXGI's duplication made and its
    // first frame had), so no reading waits for it.
    if let Ok(inner) = os_inner(&window) {
        let (x0, x1, rows) = block(inner);
        crate::screen_space::prepare_read(x0, x1, &rows);
    }
    ask_page(
        app,
        "background.trace",
        json!({ "window": label, "action": "start", "follow": params["follow"].as_bool().unwrap_or(true) }),
    )?;
    std::thread::sleep(Duration::from_millis(200));
    let scale = window.scale_factor().unwrap_or(1.0);
    let start = window
        .outer_position()
        .map_err(|e| RpcError::failed(e.to_string()))?
        .to_logical::<f64>(scale);
    let reference = read_screen(os_inner(&window)?);
    let sign = if dx < 0.0 { -1.0 } else { 1.0 };
    // The readings, on a thread of their own: (when, how far the picture moved with the window).
    let reading = Arc::new(std::sync::atomic::AtomicBool::new(true));
    // The reader stops however this ends: a step that fails returns early and must not leave it
    // reading the screen for the rest of the run.
    struct StopReading(Arc<AtomicBool>);
    impl Drop for StopReading {
        fn drop(&mut self) {
            self.0.store(false, Ordering::SeqCst);
        }
    }
    let _stop_reading = StopReading(reading.clone());
    let reader = {
        let (reading, window, reference) = (reading.clone(), window.clone(), reference.clone());
        std::thread::spawn(move || {
            let mut seen: Vec<(f64, f64)> = Vec::new();
            // (how many reads, and how long they took in all, ms)
            let mut reads = (0u32, 0.0);
            let Some(reference) = reference else {
                return (seen, crate::screen_space::read_by(), reads);
            };
            while reading.load(Ordering::SeqCst) {
                if let Ok(inner) = os_inner(&window) {
                    let began = Instant::now();
                    let columns = read_screen(inner);
                    reads.0 += 1;
                    reads.1 += began.elapsed().as_secs_f64() * 1000.0;
                    if let Some((s, _)) = columns.and_then(|c| column_shift(&reference, &c)) {
                        seen.push((now_ms(), f64::from(s) * sign / scale));
                    }
                }
                std::thread::sleep(Duration::from_millis(2));
            }
            (seen, crate::screen_space::read_by(), reads)
        })
    };
    crate::screen_space::harness_drag(&window, true);
    std::thread::sleep(Duration::from_millis(30));
    let mut timeline = Vec::new();
    let drag_began = now_ms();
    let mut jumped_at = None;
    let began = Instant::now();
    let mut x = start.x;
    // `unsynced`: steps 7 to 13 ms apart, from a fixed sequence that no display's rate divides, so a
    // value fitted on it is not fitted to the display's vsync.
    let unsynced = params["unsynced"].as_bool().unwrap_or(false);
    let mut seed: u32 = 0x2545_f491;
    let mut at = began;
    for i in 1..=steps {
        at += if unsynced {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            Duration::from_millis(7 + u64::from((seed >> 16) % 7))
        } else {
            interval
        };
        if let Some(wait) = at.checked_duration_since(Instant::now()) {
            std::thread::sleep(wait);
        }
        let is_jump = jump_at == Some(i);
        x += if is_jump { jump * sign } else { dx };
        window
            .set_position(tauri::LogicalPosition::new(x, start.y))
            .map_err(|e| RpcError::failed(e.to_string()))?;
        if is_jump {
            jumped_at = Some(now_ms());
        }
        let inner = os_inner(&window)?;
        timeline.push(json!({ "t": now_ms(), "x": inner.0, "y": inner.1 }));
    }
    std::thread::sleep(interval);
    let drag_ended = now_ms();
    crate::screen_space::harness_drag(&window, false);
    // A snap at the drop: one large move at once, the drag over.
    let mut snapped_at = None;
    if let Some(by) = snap {
        std::thread::sleep(Duration::from_millis(10));
        x += by * sign;
        window
            .set_position(tauri::LogicalPosition::new(x, start.y))
            .map_err(|e| RpcError::failed(e.to_string()))?;
        snapped_at = Some(now_ms());
        let inner = os_inner(&window)?;
        timeline.push(json!({ "t": now_ms(), "x": inner.0, "y": inner.1 }));
    }
    std::thread::sleep(Duration::from_millis(150));
    reading.store(false, Ordering::SeqCst);
    let (seen, read_by, reads) = reader.join().unwrap_or((Vec::new(), "none", (0, 0.0)));
    let read_ms = (reads.0 > 0).then(|| (reads.1 / f64::from(reads.0) * 10.0).round() / 10.0);
    std::thread::sleep(Duration::from_millis(150));
    let model = ask_page(
        app,
        "background.trace",
        json!({ "window": label, "action": "stop", "timeline": timeline }),
    )?;
    let round = |v: f64| (v * 10.0).round() / 10.0;
    // The drag's steps: from its start to its end, less the 100 ms after a jump.
    let in_drag: Vec<f64> = seen
        .iter()
        .filter(|(t, _)| *t >= drag_began && *t <= drag_ended)
        .filter(|(t, _)| jumped_at.is_none_or(|j| *t < j || *t > j + 100.0))
        .map(|(_, s)| *s)
        .collect();
    let after = |from: Option<f64>| -> Option<f64> {
        let from = from?;
        // From a frame on: before, the screen may still show the window where it was (the system's
        // place runs ahead of the composed frame), and the rows read there say nothing of the picture.
        seen.iter()
            .filter(|(t, _)| *t >= from + 17.0 && *t <= from + 100.0)
            .map(|(_, s)| *s)
            .reduce(f64::min)
            .map(round)
    };
    let jitter = (in_drag.len() > 1).then(|| {
        let mean = in_drag.iter().sum::<f64>() / in_drag.len() as f64;
        round(
            (in_drag.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / in_drag.len() as f64).sqrt(),
        )
    });
    let step_jitter = (in_drag.len() > 1).then(|| {
        round(
            in_drag.windows(2).map(|w| (w[1] - w[0]).abs()).sum::<f64>()
                / (in_drag.len() - 1) as f64,
        )
    });
    // `needReadings`: the drag's readings asked for. Fewer, with reads too slow for that many in the
    // drag, is the screen's reader too slow, said as such: not a lag of the app's; fewer from enough
    // reads is the picture not found where it was on the screen.
    if let Some(need) = params["needReadings"].as_u64() {
        if reference.is_some() && (in_drag.len() as u64) < need {
            let notes = crate::screen_space::read_notes();
            let notes = if notes.is_empty() {
                "none".to_string()
            } else {
                notes.join("; ")
            };
            let ms = read_ms.unwrap_or(f64::INFINITY);
            let drag_ms = drag_ended - drag_began;
            return Err(RpcError::failed(if ms * need as f64 > drag_ms {
                format!(
                        "the screen reader was too slow, not the app: {} readings in the {drag_ms:.0} ms \
                         drag ({need} needed), {ms:.1} ms a read by {read_by} ({} reads); DXGI: {notes}",
                        in_drag.len(),
                        reads.0
                    )
            } else {
                format!(
                        "{} readings in the drag ({need} needed) of {} reads at {ms:.1} ms by {read_by}: \
                         the reads were fast enough but did not find the picture's grid lines where they \
                         were (the picture not shown as before: the app?); DXGI: {notes}",
                        in_drag.len(),
                        reads.0
                    )
            }));
        }
    }
    // The readings' 10th percentile: how far ahead, but for the read noise's outliers (a reading as the
    // screen still shows the window's last place).
    let ahead10 = {
        let mut v = in_drag.clone();
        v.sort_by(|a, b| a.total_cmp(b));
        v.get(v.len() / 10).copied().map(round)
    };
    Ok(json!({
        "model": model,
        // How the screen was read: "dxgi" (the desktop's frames), "gdi" (copies off it) or "none".
        "readBy": read_by,
        // The reads' mean time, ms (the reader thread's, through the drag and the 150 ms after).
        "readMs": read_ms,
        // What DXGI's calls answered (HRESULTs, adapters and outputs tried), where it was tried.
        "readNotes": crate::screen_space::read_notes(),
        "screen": reference.as_ref().map(|r| json!({
            "lines": r.len(),
            "readings": in_drag.len(),
            "trailPx": (!in_drag.is_empty()).then(|| round(in_drag.iter().sum::<f64>() / in_drag.len() as f64)),
            "aheadPx": in_drag.iter().copied().reduce(f64::min).map(round),
            "ahead10Px": ahead10,
            // How much the picture's place against the window wobbles from reading to reading: the
            // standard deviation of the drag's readings, and the mean change between successive ones
            // (stutter, where the mean trail says nothing).
            "jitterPx": jitter,
            "stepJitterPx": step_jitter,
            "behindPx": in_drag.iter().copied().reduce(f64::max).map(round),
            "jumpAheadPx": after(jumped_at),
            "snapAheadPx": after(snapped_at),
        })),
    }))
}

/// Where `window`'s page's top left is on the desktop, as the system has it, apart from tao and from
/// screen_space.rs: in the desktop's units (screen_space.rs: Windows physical px, macOS points, Linux
/// logical px). Windows: the web view's host window's rect; macOS: the web view's bounds converted to
/// the screen (from the primary display's top left); X11: the web view's widget against its toplevel
/// GDK window's origin; KDE on Wayland: KWin's client area, by a script of its own.
pub(super) fn os_inner(window: &tauri::WebviewWindow) -> Result<(f64, f64), RpcError> {
    #[cfg(target_os = "linux")]
    if crate::screen_space::wayland() {
        return tauri::async_runtime::block_on(crate::kwin::client_place(window))
            .map(|p| (p.x, p.y))
            .ok_or_else(|| RpcError::failed("KWin did not say where the window is"));
    }
    #[cfg(windows)]
    {
        crate::frame::webview_screen_origin(window)
            .map(|(x, y)| (x as f64, y as f64))
            .ok_or_else(|| RpcError::failed("no web view window"))
    }
    #[cfg(not(windows))]
    {
        let (tx, rx) = mpsc::channel::<Option<(f64, f64)>>();
        window
                .with_webview(move |webview| {
                    // SAFETY: wry's live WKWebView and its NSWindow, messaged on the main thread
                    // (`with_webview`) with AppKit's selectors and types; the primary screen is
                    // checked non-null.
                    #[cfg(target_os = "macos")]
                    let at = unsafe {
                        use objc2::msg_send;
                        use objc2::runtime::AnyObject;
                        use objc2_foundation::NSRect;
                        let view = webview.inner() as *mut AnyObject;
                        let win = webview.ns_window() as *mut AnyObject;
                        let bounds: NSRect = msg_send![view, bounds];
                        let in_window: NSRect = msg_send![view, convertRect: bounds, toView: std::ptr::null_mut::<AnyObject>()];
                        let on_screen: NSRect = msg_send![win, convertRectToScreen: in_window];
                        let screens: *mut AnyObject = msg_send![objc2::class!(NSScreen), screens];
                        let primary: *mut AnyObject = msg_send![screens, firstObject];
                        (!primary.is_null()).then(|| {
                            let p: NSRect = msg_send![primary, frame];
                            (
                                on_screen.origin.x,
                                p.size.height - (on_screen.origin.y + on_screen.size.height),
                            )
                        })
                    };
                    #[cfg(target_os = "linux")]
                    let at = {
                        use gtk::prelude::*;
                        let view = webview.inner();
                        let top = view.toplevel();
                        top.as_ref()
                            .and_then(|t| view.translate_coordinates(t, 0, 0))
                            .zip(top.and_then(|t| t.window()))
                            .map(|((x, y), w)| {
                                let (_, ox, oy) = w.origin();
                                ((ox + x) as f64, (oy + y) as f64)
                            })
                    };
                    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
                    let at = {
                        let _ = webview;
                        None
                    };
                    let _ = tx.send(at);
                })
                .map_err(|e| RpcError::failed(e.to_string()))?;
        rx.recv_timeout(Duration::from_secs(5))
            .map_err(|_| RpcError::failed("the engine did not answer"))?
            .ok_or_else(|| RpcError::failed("the web view's place could not be read"))
    }
}

/// The client area's size where the place is KWin's (`os_inner` on KDE's Wayland), logical px; None
/// elsewhere, where the place is read from the web view itself.
pub(super) fn os_size(window: &tauri::WebviewWindow) -> Option<(f64, f64)> {
    #[cfg(target_os = "linux")]
    if crate::screen_space::wayland() {
        return tauri::async_runtime::block_on(crate::kwin::client_place(window))
            .map(|p| (p.width, p.height));
    }
    let _ = window;
    None
}

pub(super) fn num(v: &Value, key: &str) -> Result<f64, RpcError> {
    v[key]
        .as_f64()
        .ok_or_else(|| RpcError::failed(format!("background.screen gave no {key}")))
}

/// Whether the window's background picture is where the desktop says, against an outside reading
/// of the window's place (`os_inner`), not Termpaper's own: the picture's top left on the desktop
/// (its place in the page times the window's units per CSS px, plus where the system has the page)
/// against where covering the desktop's box puts it (centered on it), within `tolerance` desktop
/// units (2 by default). `offBy` says by how much; `termpaperOffBy` how far Termpaper's own reading of
/// the window's place is from the system's.
pub(super) fn background_truth(app: &tauri::AppHandle, params: Value) -> Result<Value, RpcError> {
    let window = window_of(app, &params)?;
    let page = ask_page(app, "background.screen", params.clone())?;
    let (ox, oy) = os_inner(&window)?;
    let g = &page["geometry"];
    if g.is_null() {
        return Ok(json!({ "mode": page["mode"], "matches": false, "why": "not in screen space" }));
    }
    let pic = &page["pictureExact"];
    let d = &g["desktop"];
    let k = num(g, "unitsPerCss")?;
    let tolerance = params["tolerance"].as_f64().unwrap_or(2.0);
    let (dx, dy, dw, dh) = (
        num(d, "x")?,
        num(d, "y")?,
        num(d, "width")?,
        num(d, "height")?,
    );
    let (pl, pt, pw, ph) = (
        num(pic, "left")?,
        num(pic, "top")?,
        num(pic, "width")?,
        num(pic, "height")?,
    );
    let want = (dx + (dw - pw * k) / 2.0, dy + (dh - ph * k) / 2.0);
    let got = (pl * k + ox, pt * k + oy);
    let off = (got.0 - want.0, got.1 - want.1);
    let round = |v: f64| (v * 10.0).round() / 10.0;
    // KDE on Wayland: the place is KWin's clientGeometry, the source the watch follows too, so a
    // margin between it and the page (a shadow, a decoration) would move both alike. Its size must
    // then be the page's own (its view times the units per CSS px), which such a margin breaks.
    let size_off = os_size(&window)
        .map(|(w, h)| -> Result<(f64, f64), RpcError> {
            Ok((
                w - num(&page["view"], "width")? * k,
                h - num(&page["view"], "height")? * k,
            ))
        })
        .transpose()?;
    let size_ok = size_off.is_none_or(|(w, h)| w.abs() <= tolerance && h.abs() <= tolerance);
    Ok(json!({
        "matches": off.0.abs() <= tolerance && off.1.abs() <= tolerance && size_ok,
        "mode": page["mode"],
        "offBy": { "dx": round(off.0), "dy": round(off.1) },
        "sizeOffBy": size_off.map(|(w, h)| json!({ "dw": round(w), "dh": round(h) })),
        "system": { "x": ox, "y": oy },
        "termpaperOffBy": { "dx": round(num(g, "x")? - ox), "dy": round(num(g, "y")? - oy) },
        "unitsPerCss": k,
    }))
}

/// Whether windows `a` and `b` show one picture where they overlap: points on the desktop over both
/// windows' panes (clear of each pane's top, where its bar and prompt are), read from each window's
/// own snapshot at the place the system has each window (`os_inner`), along runs a pixel apart. A
/// point matches when the other window has its color within 40 a channel at it or a device pixel
/// beside it; `matched` when every point does, and the same runs read 4 px apart do not
/// (`discriminates`: the picture has the detail to show a misalignment).
pub(super) fn background_match(app: &tauri::AppHandle, params: Value) -> Result<Value, RpcError> {
    struct Side {
        os: (f64, f64),
        k: f64,
        view: (f64, f64),
        area: (f64, f64, f64, f64),
        png: (u32, u32, Vec<u8>),
    }
    let side = |label: &str| -> Result<Side, RpcError> {
        let p = json!({ "window": label });
        let window = window_of(app, &p)?;
        // Its terminals drawn again first: a snapshot then has them as the screen does.
        let page = ask_page(
            app,
            "background.screen",
            json!({ "window": label, "refresh": true }),
        )?;
        if page["geometry"].is_null() {
            return Err(RpcError::failed(format!(
                "window {label} is not in screen space"
            )));
        }
        let os = os_inner(&window)?;
        let k = num(&page["geometry"], "unitsPerCss")?;
        let view = (num(&page["view"], "width")?, num(&page["view"], "height")?);
        let a = &page["area"];
        let area = (
            num(a, "left")?,
            num(a, "top")?,
            num(a, "width")?,
            num(a, "height")?,
        );
        let turn = app
            .state::<crate::capture::Windows>()
            .of(window.label())
            .capture
            .clone();
        let png = shoot(window.clone(), turn)?;
        let png = decode_rgba(&png).ok_or("the snapshot could not be read")?;
        Ok(Side {
            os,
            k,
            view,
            area,
            png,
        })
    };
    let a = side(params["a"].as_str().unwrap_or("main"))?;
    let b = side(params["b"].as_str().ok_or("no window b")?)?;
    // Each pane area on the desktop, clear of its top (bar and prompt).
    const CLEAR_TOP: f64 = 60.0;
    let on_desktop = |s: &Side| {
        (
            s.os.0 + s.area.0 * s.k,
            s.os.1 + (s.area.1 + CLEAR_TOP) * s.k,
            s.os.0 + (s.area.0 + s.area.2) * s.k,
            s.os.1 + (s.area.1 + s.area.3) * s.k,
        )
    };
    let (ra, rb) = (on_desktop(&a), on_desktop(&b));
    let both = (
        ra.0.max(rb.0),
        ra.1.max(rb.1),
        ra.2.min(rb.2),
        ra.3.min(rb.3),
    );
    if both.2 - both.0 < 8.0 || both.3 - both.1 < 8.0 {
        return Err(RpcError::failed("the windows' panes do not overlap"));
    }
    let pixel = |s: &Side, x: f64, y: f64| -> (i64, i64) {
        let cx = (x - s.os.0) / s.k;
        let cy = (y - s.os.1) / s.k;
        (
            (cx / s.view.0 * s.png.0 as f64) as i64,
            (cy / s.view.1 * s.png.1 as f64) as i64,
        )
    };
    let color = |s: &Side, (px, py): (i64, i64)| -> Option<[u8; 3]> {
        let (w, h, rgba) = (&s.png.0, &s.png.1, &s.png.2);
        if px < 0 || py < 0 || px >= *w as i64 || py >= *h as i64 {
            return None;
        }
        let at = (py as usize * *w as usize + px as usize) * 4;
        Some([rgba[at], rgba[at + 1], rgba[at + 2]])
    };
    let hex = |c: [u8; 3]| format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2]);
    // The color of b nearest a's at desktop point (x, y), b read `shift` device px off (along the
    // run), within a device pixel each way: (a's, b's, the largest channel difference).
    let compare = |x: f64, y: f64, shift: (i64, i64)| -> Option<([u8; 3], [u8; 3], i32)> {
        let ca = color(&a, pixel(&a, x, y))?;
        let (bx, by) = pixel(&b, x, y);
        let mut best: Option<([u8; 3], i32)> = None;
        for ddx in -1..=1 {
            for ddy in -1..=1 {
                if let Some(cb) = color(&b, (bx + shift.0 + ddx, by + shift.1 + ddy)) {
                    let diff = (0..3)
                        .map(|i| (ca[i] as i32 - cb[i] as i32).abs())
                        .max()
                        .unwrap_or(0);
                    if best.is_none_or(|(_, d)| diff < d) {
                        best = Some((cb, diff));
                    }
                }
            }
        }
        best.map(|(cb, d)| (ca, cb, d))
    };
    // Runs a desktop unit apart across the whole overlap, three across and three down, so each
    // crosses the picture's lines (the grid's, the diagonals): a window off by 2 px or more shows
    // there. The same runs read with b shifted 4 px along them must not all match (`discriminates`):
    // the picture has the detail to tell, else the check proves nothing.
    let mut runs: Vec<(f64, f64, (i64, i64))> = Vec::new();
    for f in [0.25, 0.5, 0.75] {
        let y = both.1 + (both.3 - both.1) * f;
        let mut x = both.0 + 2.0;
        while x < both.2 - 2.0 {
            runs.push((x, y, (4, 0)));
            x += 1.0;
        }
        let x = both.0 + (both.2 - both.0) * f;
        let mut y = both.1 + 2.0;
        while y < both.3 - 2.0 {
            runs.push((x, y, (0, 4)));
            y += 1.0;
        }
    }
    const CLOSE: i32 = 40;
    let mut points = 0;
    let mut worst: Option<Value> = None;
    let mut worst_diff = -1;
    let mut shifted_off = 0;
    for (x, y, shift) in runs {
        let Some((ca, cb, diff)) = compare(x, y, (0, 0)) else {
            continue;
        };
        points += 1;
        if diff > worst_diff {
            worst_diff = diff;
            worst = Some(
                json!({ "x": x.round(), "y": y.round(), "a": hex(ca), "b": hex(cb), "diff": diff }),
            );
        }
        if compare(x, y, shift).is_some_and(|(_, _, d)| d > CLOSE) {
            shifted_off += 1;
        }
    }
    let matched = points >= 100 && worst_diff <= CLOSE;
    let discriminates = shifted_off >= 4;
    Ok(json!({
        "matched": matched && discriminates,
        "discriminates": discriminates,
        "points": points,
        "shiftedOff": shifted_off,
        "worst": worst,
        "overlap": { "left": both.0.round(), "top": both.1.round(), "right": both.2.round(), "bottom": both.3.round() },
    }))
}

/// The snapshot `png` read at the points `asked` names: whether each is the page's color, what each is,
/// and the snapshot's size.
pub(super) fn render_seen(
    asked: &Value,
    png: &[u8],
) -> Result<(bool, Vec<Value>, [u32; 2]), RpcError> {
    let (width, height, rgba) = decode_rgba(png).ok_or("the snapshot could not be read")?;
    let view_w = asked["width"]
        .as_f64()
        .filter(|w| *w > 0.0)
        .ok_or("no page width")?;
    let view_h = asked["height"]
        .as_f64()
        .filter(|h| *h > 0.0)
        .ok_or("no page height")?;
    let want = parse_hex(asked["color"].as_str().unwrap_or("")).ok_or("no color to look for")?;
    let mut seen = Vec::new();
    let mut matched = true;
    for p in asked["points"].as_array().cloned().unwrap_or_default() {
        let (Some(x), Some(y)) = (p["x"].as_f64(), p["y"].as_f64()) else {
            continue;
        };
        let px = ((x / view_w) * width as f64) as usize;
        let py = ((y / view_h) * height as f64) as usize;
        let at = (py.min(height as usize - 1) * width as usize + px.min(width as usize - 1)) * 4;
        let c = [rgba[at], rgba[at + 1], rgba[at + 2]];
        let close = c
            .iter()
            .zip(want.iter())
            .all(|(a, b)| (*a as i32 - *b as i32).abs() <= 24);
        matched &= close;
        seen.push(json!({ "what": p["what"], "color": format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2]), "close": close }));
    }
    Ok((matched && !seen.is_empty(), seen, [width, height]))
}

pub(super) fn parse_hex(text: &str) -> Option<[u8; 3]> {
    let hex = text.strip_prefix('#')?;
    if hex.len() != 6 {
        return None;
    }
    let at = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).ok();
    Some([at(0)?, at(2)?, at(4)?])
}

/// A PNG's pixels as 8-bit RGBA, with its size.
pub(super) fn decode_rgba(png: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(png));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let mut buf = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buf).ok()?;
    let pixels = &buf[..info.buffer_size()];
    let rgba = match info.color_type {
        png::ColorType::Rgba => pixels.to_vec(),
        png::ColorType::Rgb => pixels
            .chunks(3)
            .flat_map(|c| [c[0], c[1], c[2], 255])
            .collect(),
        png::ColorType::GrayscaleAlpha => pixels
            .chunks(2)
            .flat_map(|c| [c[0], c[0], c[0], c[1]])
            .collect(),
        png::ColorType::Grayscale => pixels.iter().flat_map(|&g| [g, g, g, 255]).collect(),
        png::ColorType::Indexed => return None,
    };
    Some((info.width, info.height, rgba))
}

#[cfg(windows)]
pub(super) fn shoot(
    window: tauri::WebviewWindow,
    turn: Arc<tauri::async_runtime::Mutex<()>>,
) -> Result<Vec<u8>, RpcError> {
    use base64::Engine;
    let shot = tauri::async_runtime::block_on(async move {
        let _turn = turn.lock().await;
        crate::capture::devtools::call(
            &window,
            None,
            "Page.captureScreenshot",
            json!({ "format": "png", "fromSurface": true, "captureBeyondViewport": false }),
        )
        .await
    })?;
    let data = shot["data"]
        .as_str()
        .ok_or("Page.captureScreenshot gave no data")?;
    base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| RpcError::failed(e.to_string()))
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) fn shoot(
    window: tauri::WebviewWindow,
    turn: Arc<tauri::async_runtime::Mutex<()>>,
) -> Result<Vec<u8>, RpcError> {
    // The turn is held here, and given back when the snapshot is in or has been given up on: a
    // snapshot WebKit never finishes holds no later capture up.
    let _turn = tauri::async_runtime::block_on(turn.lock_owned());
    let (tx, rx) = mpsc::channel::<Result<Vec<u8>, String>>();
    window
        .with_webview(move |webview| {
            let done = move |result| {
                let _ = tx.send(result);
            };
            #[cfg(target_os = "macos")]
            {
                // SAFETY: `inner()` is wry's live WKWebView, borrowed on the main thread for
                // the call.
                let wk = unsafe { &*(webview.inner() as *const objc2_web_kit::WKWebView) };
                crate::capture::mac::snapshot_as_shown(wk, done);
            }
            #[cfg(target_os = "linux")]
            crate::capture::linux::snapshot_as_shown(&webview.inner(), done);
        })
        .map_err(|e| RpcError::failed(e.to_string()))?;
    // How long a snapshot may take.
    rx.recv_timeout(Duration::from_secs(10))
        .map_err(|_| RpcError::failed("the snapshot did not finish"))?
        .map_err(RpcError::failed)
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
pub(super) fn shoot(
    _: tauri::WebviewWindow,
    _: Arc<tauri::async_runtime::Mutex<()>>,
) -> Result<Vec<u8>, RpcError> {
    Err(RpcError::failed("no snapshot on this platform"))
}
