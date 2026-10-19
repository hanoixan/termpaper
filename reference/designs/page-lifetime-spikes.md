# B3 spike findings (2026-10-19)

Copied from the spikes' scratch notes; harnesses and PNGs were throwaway.

Windows (WebView2 155, DPR 1): CDP Emulation.setDefaultBackgroundColorOverride{a:0} + Page.captureScreenshot{clip,fromSurface:true} (or CapturePreview PNG + crop) keep exact alpha ONLY if everything else is hidden during the call; still == live frame over theme bg (0 diff / 115200 px). Latency 58-66 ms; terminal hidden 70-107 ms (4-6 frames), cannot shorten (restoring early re-includes terminal). Off screen (display:none, overflow-clipped, below viewport even with captureBeyondViewport) -> empty. Minimized works (wry doesn't hide webview). Controller SetIsVisible(false) -> calls hang (need timeout). OOPIF session: captureScreenshot/startScreencast refused ("top-level targets only"); LayerTree.makeSnapshot+replaySnapshot on the iframe session isolates the frame with exact alpha and no hiding, but drops <canvas>/video/WebGL layers. HeadlessExperimental unavailable; DOMSnapshot = no pixels. Sandboxed iframe not OOP with Termpaper's args unless IsolateSandboxedIframes is enabled; results identical either way.
Linux (WSL Ubuntu 22.04, WebKitGTK 2.42.5 / 4.0 API; C test): webkit_web_view_get_snapshot TRANSPARENT_BACKGROUND exact alpha; FULL_DOCUMENT captures below-viewport; iconified/hidden window ok; display:none / clipped -> empty; 1-7 ms; hide/restore ~25 ms; no per-iframe API, no CDP.
macOS (source research, WKWebView.mm): takeSnapshot = software paint; transparency needs private _usesTransparentBackground (14.2+); whole-document needs private _usesContentsRect (15+); misses hardware-accelerated content (WebGL, video, maybe GPU canvas); no per-iframe snapshot.
Tauri: with_webview -> controller() (Win), inner() WKWebView ptr (mac), webkit2gtk::WebView (Linux).
Artifacts: samples/, run1..run4/, linux/out/, host/ (Rust), page.html, page4.html, linux/snap.c.

## Pause spike (Windows, controller summary; harness tmp/pause-spike/)
Recipe (per frame; works OOPIF or same-process): DOM.getDocument/querySelector/describeNode -> frameId; Target.setAutoAttach{flatten} -> OOPIF session if targetId==frameId else top session + default context for frameId; Runtime.enable; queryObjects(HTMLMediaElement.prototype) -> pause each (skip prototypes); queryObjects(BaseAudioContext.prototype) -> close; evaluate: append style *{animation-play-state:paused!important;transition:none!important}, getAnimations().pause(), clear timeout/rAF ids up to a fresh id; releaseObjectGroup. Capture when next shown (findings above).
Stops: rAF, timers, CSS anim/transitions, video, <audio> incl detached, Web Audio incl scheduled; IsDocumentPlayingAudio false <700 ms; siblings/host unaffected. Still shows state at pause (canvas count, video frame); CSS animation shows first keyframe; transitions jump to end.
Rejected: Debugger.pause (whole renderer; hangs capture), setScriptExecutionDisabled (whole process), setWebLifecycleState (top-level only), virtual time.
Cost: attach 8-42 ms, map 15-22, freeze 40-75 (GC), show->capture 80-130.
Caveats: OOPIF vs same-process varies between launches without a flag -> set --enable-features=IsolateSandboxedIframes explicitly. Not stopped: message/event listeners, promise/MessageChannel loops, AudioContext created after a later click -> remove frame as soon as captured. Navigation gives a new live document.

## macOS spike (26.2 arm64; Swift + wry 0.54.2/tao 0.34.5; evidence tmp/capture-spike/mac/out/)
Method: in one run-loop turn queue evaluateJavaScript(hide) -> takeSnapshot(config rect, private _usesTransparentBackground) -> evaluateJavaScript(restore); web process paints snapshot in software from DOM without a rendering update: 2-9 ms, 0 rAFs hidden, blink detector 0 samples (vs 20-38 ms visible blink if waiting rAFs). Exact alpha (sRGB+alpha). All content: 2D canvas, WebGL (with/without preserveDrawingBuffer), captureStream video, CSS animation at current position. wry still == Swift still (0 diff).
Off screen: minimized/occluded/ordered-out/app-hidden all work. Below viewport: needs private _usesContentsRect (whole document; crop yourself; doc size = last UI commit, so a layout change in the same turn isn't seen). display:none and overflow-clipped -> empty.
Scale: snapshotWidth = width x backingScaleFactor gives true 2x (Retina untested; display at 1.0).
Site isolation off by default; irrelevant.
Caveats: under wry the public config gives opaque white -> private SPI required (_setUsesTransparentBackground: 14.2+, _setUsesContentsRect: 15+) via respondsToSelector/msg_send with fallback; App Store risk (Tauri transparency already uses macos-private-api). Hide must be committed before snapshot queued.
Rust installed on the Mac via rustup (~/.cargo, ~/.rustup), left in place.

## Windows timing spike (controller summary; tmp/timing-spike/, 12 reps, 57 Hz, OOP/SP x DPR1/2)
A screen capture on screen: done 98-225 ms, blink 95-216 ms (6-11 frames) — visible; 5 items sequential blink 470-620 ms; batched one capture 95-170 ms blink (still visible). Off screen: pause 33-101 ms (queryObjects GC 27-33 OOP, 45-64 SP; SP x5 up to 18 dropped host frames p95), show+capture 99-224 with blink.
B page render: small 2-19 ms, medium 16-30, heavy 58-86, 5 parallel 34-96; no blink; host jank <=1 dropped frame p95 (SP); no long tasks anywhere. Heavy breakdown: wait rAF 6-17, canvas/video to data URL 8-10, SVG decode 32-38, raster 6.
Fidelity B vs A (>24 diff): small 0-0.67%, medium 0.2-0.3%, heavy 0.15-0.7%; idle WebGL (no redraw) -> transparent in B (24% diff). B gaps: external/cross-origin images & fonts (taint), shadow DOM, nested iframes, inner scroll offsets, :hover/:focus.
Recommendation: Windows default B; A as fallback (idle WebGL, script doesn't answer).

## ConPTY collapse spike (spec 3.4; bundled conpty.dll flags 7, 60x20, two @xterm/headless 5.5.0 terminals: one collapsing, one oracle)
- PowerShell 5.1 + PSReadLine 2.0.0 (Termpaper's pty.rs prompt marks): BREAKS on the first keystroke — ConPTY turns SetConsoleCursorPosition into absolute moves (`\x1b[10;9H` while the collapsed prompt is on row 4); text lands below a ghost prompt, the blank rows come back; only cls re-syncs.
- cmd (PROMPT with OSC 9;9): BREAKS the same way (`\x1b[15;5Hecho`).
- WSL bash (Ubuntu 22.04 via wsl.exe): CORRECT through wrap, Backspace across wrap, Up, Tab, Ctrl+C, 50-line scroll, resize, clear — ConPTY passes relative moves through; after a resize it asks `\x1b[6n` and follows the terminal's reply.
- SSH (ssh.exe -tt to sshd in WSL): CORRECT, as WSL.
- Resync tricks (resize, unsolicited DSR reply, ConptyClearPseudoConsole): none fixes PowerShell/cmd (an unsolicited DSR reply even ate a typed character).
- Untested: Git Bash; Windows console programs run from WSL (interop broken in this distro).
- Decision: collapse only where the line editor runs beyond ConPTY (WSL, SSH); off for PowerShell, cmd, Git Bash and anything else directly on ConPTY.
