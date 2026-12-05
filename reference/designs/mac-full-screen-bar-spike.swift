// Termpaper toolbar spike: a fake HTML tab bar tied to an NSTitlebarAccessoryViewController
// in full screen, to see whether macOS keeps its menu bar down while the pointer is over it.
//
// Architectures (--variant):
//   A-D  round 1: the bar is a WKWebView inside the accessory; "+" list inline (clipped).
//   E    hover catcher: the accessory is a clear NSView that forwards mouse events to the main
//        page's WKWebView; the page draws the bar where the accessory sits, list in the page.
//   F    popup for lists: as A, but "+" opens its list in a borderless non-activating NSPanel.
//   G    as E, but while the page's "+" list is open (in full screen) the catcher grows down over
//        the list, so the pointer over the list is still over macOS's toolbar window. --grow picks
//        how: accessory (default; the accessory view's height, falling back to child if AppKit
//        does not grow it), minheight (as accessory, plus fullScreenMinHeight = the grown height),
//        child (a transparent child window of the toolbar window over the list area).
import Cocoa
import WebKit

// ---------- config ----------
enum Presence: String { case always, fullscreen }
struct Config {
    var presence: Presence = .always
    var minHeight: CGFloat = 0
    var variant = "A"
    var arch = "A"          // A (round 1, also B-D), E, F or G
    var clearBg = false     // try to make the full screen toolbar window's background clear
    var grow = "accessory"  // G: accessory, minheight or child
    var catchAlpha = false  // E/G: give the catcher (and G's child window) 1% black so it hit-tests
    var nativeMenu = false  // I: + opens a native NSMenu instead of the page's list
    var pin = false         // H: while the list is open, drop autoHideMenuBar from NSApp.presentationOptions
    var catcher: Bool { arch == "E" || arch == "G" }
}
func parseArgs() -> Config {
    var c = Config()
    let a = CommandLine.arguments
    var i = 1
    while i < a.count {
        let k = a[i]; let v = i + 1 < a.count ? a[i + 1] : ""
        switch k {
        case "--variant":
            c.variant = v.uppercased()
            switch c.variant {
            case "A": c.presence = .always; c.minHeight = 0
            case "B": c.presence = .always; c.minHeight = 36
            case "C": c.presence = .fullscreen; c.minHeight = 0
            case "D": c.presence = .fullscreen; c.minHeight = 36
            case "E": c.presence = .always; c.minHeight = 0; c.arch = "E"; c.clearBg = true
            case "F": c.presence = .always; c.minHeight = 0; c.arch = "F"
            case "G": c.presence = .always; c.minHeight = 0; c.arch = "G"; c.clearBg = true
            case "I": c.presence = .always; c.minHeight = 0; c.arch = "G"; c.clearBg = true; c.grow = "child"; c.nativeMenu = true
            case "H": c.presence = .always; c.minHeight = 0; c.arch = "G"; c.clearBg = true; c.grow = "child"; c.pin = true
            default: c.variant = "A"
            }
            i += 1
        case "--grow":
            if ["accessory", "minheight", "child"].contains(v) { c.grow = v }
            i += 1
        case "--presence": c.presence = Presence(rawValue: v) ?? .always; c.variant = "custom"; i += 1
        case "--minheight": c.minHeight = CGFloat(Double(v) ?? 0); c.variant = "custom"; i += 1
        case "--clear": c.clearBg = (v == "1" || v == "on"); i += 1
        case "--catch": c.catchAlpha = (v == "1" || v == "on"); i += 1
        case "--pin": c.pin = (v == "1" || v == "on"); i += 1
        default: break
        }
        i += 1
    }
    return c
}
var config = parseArgs()
let barHeight: CGFloat = 36
let listRows = 8
let listSize = NSSize(width: 222, height: CGFloat(listRows * 28 + 2))

// A fully clear window area lets the mouse through to the window below; 1% black hit-tests.
func catcherColor() -> NSColor { config.catchAlpha ? NSColor(calibratedWhite: 0, alpha: 0.01) : .clear }

// ---------- logging ----------
let logURL = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("tp-toolbar-spike/log.txt")
let logFmt: DateFormatter = { let f = DateFormatter(); f.dateFormat = "HH:mm:ss.SSS"; return f }()
func log(_ s: String) {
    let line = "\(logFmt.string(from: Date())) \(s)\n"
    if !FileManager.default.fileExists(atPath: logURL.path) {
        FileManager.default.createFile(atPath: logURL.path, contents: nil)
    }
    if let h = try? FileHandle(forWritingTo: logURL) {
        h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); try? h.close()
    }
}
func cfgString() -> String {
    "variant=\(config.variant) arch=\(config.arch) presence=\(config.presence.rawValue) fullScreenMinHeight=\(Int(config.minHeight)) clearBg=\(config.clearBg ? 1 : 0) catchAlpha=\(config.catchAlpha ? 1 : 0)\(config.arch == "G" ? " grow=\(config.grow)" : "")"
}

if CommandLine.arguments.contains("--print-config") { print(cfgString()); exit(0) }

// Cocoa (bottom-left origin) rect -> top-left screen coords like CGWindowList uses.
func topLeft(_ r: NSRect) -> NSRect {
    let h = NSScreen.screens.first?.frame.height ?? 0
    return NSRect(x: r.minX, y: h - r.maxY, width: r.width, height: r.height)
}
func fmt(_ r: NSRect) -> String { "(\(Int(r.minX)),\(Int(r.minY)) \(Int(r.width))x\(Int(r.height)))" }
func cls(_ o: AnyObject?) -> String { o.map { NSStringFromClass(type(of: $0)) } ?? "nil" }
// A view's rect (in its own coords) in top-left screen coords.
func screenTL(_ r: NSRect, in v: NSView) -> NSRect? {
    guard let w = v.window else { return nil }
    return topLeft(w.convertToScreen(v.convert(r, to: nil)))
}
func pointerTL() -> NSPoint {
    let p = NSEvent.mouseLocation
    return NSPoint(x: p.x, y: (NSScreen.screens.first?.frame.height ?? 0) - p.y)
}

// ---------- web views ----------
final class Bridge: NSObject, WKScriptMessageHandler {
    let handle: (Any) -> Void
    init(_ handle: @escaping (Any) -> Void) { self.handle = handle }
    func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage) { handle(m.body) }
}
final class FirstMouseWebView: WKWebView {
    override func acceptsFirstMouse(for e: NSEvent?) -> Bool { true }
}

func makeWebView(tag: String, html: String, frame: NSRect, transparent: Bool, firstMouse: Bool = false,
                 state: ((Any) -> Void)? = nil) -> WKWebView {
    let cfg = WKWebViewConfiguration()
    cfg.userContentController.add(Bridge { log("[\(tag) js] \($0)") }, name: "log")
    cfg.userContentController.add(Bridge { state?($0) }, name: "state")
    let wv: WKWebView = firstMouse ? FirstMouseWebView(frame: frame, configuration: cfg) : WKWebView(frame: frame, configuration: cfg)
    if transparent { wv.setValue(false, forKey: "drawsBackground") }
    wv.autoresizingMask = [.width, .height]
    wv.loadHTMLString(html, baseURL: nil)
    return wv
}

let commonJS = """
<script>
const L = s => window.webkit.messageHandlers.log.postMessage(s);
const S = o => window.webkit.messageHandlers.state.postMessage(o);
let lastMove = 0, lastDrag = 0, lastWheel = 0;
const where = e => e.clientX + ',' + e.clientY + ' on ' + (e.target.id || e.target.className || e.target.tagName);
document.documentElement.addEventListener('mouseenter', e => L('doc mouseenter ' + e.clientX + ',' + e.clientY));
document.documentElement.addEventListener('mouseleave', e => L('doc mouseleave ' + e.clientX + ',' + e.clientY));
document.addEventListener('mousemove', e => { const t = Date.now();
  if (e.buttons) { if (t - lastDrag > 200) { lastDrag = t; L('drag buttons=' + e.buttons + ' at ' + where(e)); } }
  else if (t - lastMove > 500) { lastMove = t; L('mousemove ' + e.clientX + ',' + e.clientY); } });
document.addEventListener('mousedown', e => L('mousedown button=' + e.button + ' at ' + where(e)));
document.addEventListener('mouseup', e => L('mouseup button=' + e.button + ' at ' + where(e)));
document.addEventListener('contextmenu', e => { e.preventDefault(); L('contextmenu at ' + where(e)); });
document.addEventListener('wheel', e => { const t = Date.now(); if (t - lastWheel > 300) { lastWheel = t; L('wheel dx=' + Math.round(e.deltaX) + ' dy=' + Math.round(e.deltaY) + ' at ' + where(e)); } }, {passive: true});
window.addEventListener('resize', () => L('resize viewport ' + innerWidth + 'x' + innerHeight));
</script>
"""

let barCSS = """
#bar{display:flex;height:36px;align-items:center;gap:4px;padding:0 8px;box-sizing:border-box;color:#eee;font:13px -apple-system,sans-serif}
.tab{padding:5px 14px;border-radius:6px;background:#3a3f55}
.tab:hover{background:#5a628a}
.tab.active{background:#2f7de1}
#plus{width:26px;height:24px;line-height:24px;text-align:center;border-radius:6px;background:#3a3f55;font-size:17px}
#plus:hover{background:#5a628a}
#gear{margin-left:auto;padding:4px 10px;border-radius:6px}
#gear:hover{background:#5a628a}
#list{position:absolute;top:33px;width:220px;background:#1d1f2b;border:1px solid #777;border-radius:6px;display:none;z-index:9;color:#eee;font:13px -apple-system,sans-serif}
#list div{padding:6px 10px;height:16px}
#list div:hover{background:#2f7de1}
"""
let barDivs = """
<div id="bar">
 <div class="tab active" data-n="1">Tab 1</div><div class="tab" data-n="2">Tab 2</div><div class="tab" data-n="3">Tab 3</div>
 <div id="plus">+</div><div id="gear">⚙︎</div>
</div>
"""
let listRowsHTML = (1...listRows).map { "<div data-i=\"\($0)\">List item \($0) (row \($0 * 28) px)</div>" }.joined()

// Tabs, gear, and "+": inline list (A, E) or a native panel (F, panelMode).
func barJS(panelMode: Bool) -> String { """
<script>
const plus = document.getElementById('plus'), list = document.getElementById('list');
document.querySelectorAll('.tab').forEach(t => {
  t.addEventListener('click', () => { document.querySelectorAll('.tab').forEach(x => x.classList.remove('active')); t.classList.add('active'); L('click tab ' + t.dataset.n); });
  t.addEventListener('mouseenter', () => L('hover tab ' + t.dataset.n));
});
plus.addEventListener('mouseenter', () => L('hover +'));
document.getElementById('gear').addEventListener('click', () => L('click gear'));
\(panelMode ? """
let open = false;
window.listClosed = () => { open = false; };
plus.addEventListener('click', e => { e.stopPropagation(); open = !open; const r = plus.getBoundingClientRect();
  S({panel: open ? 'open' : 'close', x: r.left, y: r.bottom - 3}); L('click + panel ' + (open ? 'open' : 'close')); });
document.addEventListener('click', () => { if (open) { open = false; S({panel: 'close'}); L('panel closed by outside click in bar'); } });
""" : """
const report = () => { const r = list.getBoundingClientRect(); S({list: list.style.display === 'block' ? [r.left, r.top, r.width, r.height] : null}); };
window.closeList = why => { if (list.style.display === 'block') { list.style.display = 'none'; L('list closed: ' + why); report(); } };
plus.addEventListener('click', e => { e.stopPropagation(); const show = list.style.display !== 'block';
  list.style.left = plus.offsetLeft + 'px'; list.style.display = show ? 'block' : 'none';
  L('click + list ' + (show ? 'opened' : 'closed') + ' (list height ' + list.offsetHeight + 'px, viewport ' + innerHeight + 'px)'); report(); });
list.addEventListener('click', e => { e.stopPropagation(); const i = e.target.dataset.i; if (i) { L('click list item ' + i); closeList('row picked'); } });
list.addEventListener('mouseover', e => { if (e.target.dataset.i) L('hover list item ' + e.target.dataset.i); });
document.addEventListener('click', () => closeList('outside click'));
""")
</script>
""" }

// Round 1 / F: the bar's own document inside the accessory web view.
func accessoryHTML(panelMode: Bool) -> String { """
<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;overflow:visible;-webkit-user-select:none;cursor:default}
body{background:rgba(30,34,52,0.55)}
\(barCSS)
</style></head><body>
\(barDivs)<div id="list">\(listRowsHTML)</div>
\(commonJS)\(barJS(panelMode: panelMode))
</body></html>
""" }

// F: the "+" list in its own panel.
let panelListHTML = """
<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;overflow:hidden;-webkit-user-select:none;cursor:default;background:transparent}
#list{position:absolute;inset:0;background:#1d1f2b;border:1px solid #777;border-radius:6px;color:#eee;font:13px -apple-system,sans-serif}
#list div{padding:6px 10px;height:16px}
#list div:hover{background:#2f7de1}
</style></head><body><div id="list">\(listRowsHTML)</div>
\(commonJS)
<script>
const list = document.getElementById('list');
list.addEventListener('mouseover', e => { if (e.target.dataset.i) L('hover list item ' + e.target.dataset.i); });
list.addEventListener('click', e => { const i = e.target.dataset.i; if (i) { L('click list item ' + i); S({pick: +i}); } });
</script></body></html>
"""

func pageHTML() -> String {
    let e = config.catcher
    return """
<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;font:15px Menlo,monospace;color:#cfe;-webkit-user-select:none;cursor:default}
body{background:linear-gradient(160deg,#103a2c,#0b1d3a 60%,#2a0c3a)}
#t{padding:120px 24px}
#barwrap{position:fixed;left:0;top:0;width:100%;height:36px;display:none;z-index:5}
#bar{background:rgba(40,46,72,0.92)}
\(barCSS)
</style></head><body><div id="t">
<p>Terminal stand-in (main WKWebView, full-size content).</p>
<p id="cfg">\(cfgString())</p>
<p>\(e ? "Variant \(config.arch): the tab bar above is drawn by this page; a clear accessory view sits over it and forwards the mouse here." : "Spike menu switches settings live.") Log: ~/tp-toolbar-spike/log.txt</p>
</div>
\(e ? "<div id=\"barwrap\">\(barDivs)<div id=\"list\">\(listRowsHTML)</div></div>" : "")
\(commonJS)
<script>document.addEventListener('click', e => L('click page ' + e.clientX + ',' + e.clientY));</script>
\(e ? barJS(panelMode: false) + """
<script>
// Native calls this whenever the accessory's rect (relative to this page) changes.
// ct/cb: how much of the accessory's top/bottom is clipped; visH 0 = accessory not visible.
window.placeBar = (x, y, w, h, ct, cb, visH) => {
  const b = document.getElementById('barwrap'), bar = document.getElementById('bar');
  if (visH <= 0 || w <= 0) { if (b.style.display !== 'none') { closeList('bar hidden'); b.style.display = 'none'; } return; }
  b.style.display = 'block'; b.style.left = x + 'px'; b.style.top = y + 'px'; b.style.width = w + 'px'; b.style.height = h + 'px';
  bar.style.clipPath = (ct > 0 || cb > 0) ? 'inset(' + ct + 'px 0 ' + cb + 'px 0)' : 'none';
};
</script>
""" : "")
</body></html>
"""
}

// ---------- accessory view ----------
// A/F: holds the bar's web view. E: is the bar ("hover catcher"), clear, forwarding the mouse.
final class AccessoryContainer: NSView {
    // E only: the main window and its page web view to forward to.
    var forwardTo: (() -> (NSWindow, WKWebView)?)?
    var onWindowChange: (() -> Void)?
    var outline = false { didSet { needsDisplay = true } }
    var name = "accessory"          // log labels: "[<name> native]" and "[<catcherTag>]"
    var catcherTag = "catcher"
    private var lastMoveLog = 0.0, lastScrollLog = 0.0

    override var isOpaque: Bool { false }
    override var mouseDownCanMoveWindow: Bool { forwardTo == nil }
    override func acceptsFirstMouse(for e: NSEvent?) -> Bool { true }
    override func draw(_ r: NSRect) {
        guard outline else { return }
        NSColor.systemRed.setStroke()
        NSBezierPath(rect: bounds.insetBy(dx: 0.5, dy: 0.5)).stroke()
    }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        var opts: NSTrackingArea.Options = [.mouseEnteredAndExited, .activeAlways, .inVisibleRect]
        if forwardTo != nil { opts.insert(.mouseMoved) }
        addTrackingArea(NSTrackingArea(rect: .zero, options: opts, owner: self, userInfo: nil))
    }
    override func viewDidMoveToWindow() {
        log("[\(name) native] moved to window \(cls(window))")
        onWindowChange?()
    }
    override func mouseEntered(with e: NSEvent) {
        log("[\(name) native] mouseEntered window=\(cls(window))")
        forward(e, as: .mouseMoved)
    }
    override func mouseExited(with e: NSEvent) {
        log("[\(name) native] mouseExited")
        forward(e, as: .mouseMoved)   // so the page drops its hover state at the exit point
    }
    override func mouseMoved(with e: NSEvent) { if !forward(e) { super.mouseMoved(with: e) } }
    override func mouseDown(with e: NSEvent) { if !forward(e) { super.mouseDown(with: e) } }
    override func mouseUp(with e: NSEvent) { if !forward(e) { super.mouseUp(with: e) } }
    override func mouseDragged(with e: NSEvent) { if !forward(e) { super.mouseDragged(with: e) } }
    override func rightMouseDown(with e: NSEvent) { if !forward(e) { super.rightMouseDown(with: e) } }
    override func rightMouseUp(with e: NSEvent) { if !forward(e) { super.rightMouseUp(with: e) } }
    override func rightMouseDragged(with e: NSEvent) { if !forward(e) { super.rightMouseDragged(with: e) } }
    override func otherMouseDown(with e: NSEvent) { if !forward(e) { super.otherMouseDown(with: e) } }
    override func otherMouseUp(with e: NSEvent) { if !forward(e) { super.otherMouseUp(with: e) } }
    override func otherMouseDragged(with e: NSEvent) { if !forward(e) { super.otherMouseDragged(with: e) } }

    // Rebuild the event for the main window at the same screen point and hand it to the page.
    @discardableResult
    func forward(_ e: NSEvent, as asType: NSEvent.EventType? = nil) -> Bool {
        guard let get = forwardTo else { return false }
        guard let (target, wv) = get(), let src = e.window else { return true }
        let screen = src.convertPoint(toScreen: e.locationInWindow)
        let loc = target.convertPoint(fromScreen: screen)
        let t = asType ?? e.type
        let buttons: [NSEvent.EventType] = [.leftMouseDown, .leftMouseUp, .leftMouseDragged, .rightMouseDown, .rightMouseUp,
                                           .rightMouseDragged, .otherMouseDown, .otherMouseUp, .otherMouseDragged]
        let isButton = buttons.contains(e.type)
        let isTracking = e.type == .mouseEntered || e.type == .mouseExited
        guard let ne = NSEvent.mouseEvent(with: t, location: loc, modifierFlags: e.modifierFlags, timestamp: e.timestamp,
                                          windowNumber: target.windowNumber, context: nil,
                                          eventNumber: isTracking ? 0 : e.eventNumber,
                                          clickCount: isButton ? e.clickCount : 0,
                                          pressure: isButton ? e.pressure : 0) else {
            log("[\(catcherTag)] could not build \(t.rawValue) event"); return true
        }
        switch t {
        case .mouseMoved: wv.mouseMoved(with: ne)
        case .leftMouseDown: wv.mouseDown(with: ne)
        case .leftMouseUp: wv.mouseUp(with: ne)
        case .leftMouseDragged: wv.mouseDragged(with: ne)
        case .rightMouseDown: wv.rightMouseDown(with: ne)
        case .rightMouseUp: wv.rightMouseUp(with: ne)
        case .rightMouseDragged: wv.rightMouseDragged(with: ne)
        case .otherMouseDown: wv.otherMouseDown(with: ne)
        case .otherMouseUp: wv.otherMouseUp(with: ne)
        case .otherMouseDragged: wv.otherMouseDragged(with: ne)
        default: break
        }
        let pageY = wv.isFlipped ? wv.convert(loc, from: nil).y : wv.bounds.height - wv.convert(loc, from: nil).y
        let desc = "[\(catcherTag)] forwarded \(isTracking ? (e.type == .mouseEntered ? "entered" : "exited") + "->" : "")type=\(t.rawValue) screen=(\(Int(screen.x)),\(Int(screen.y))) pagePt=(\(Int(wv.convert(loc, from: nil).x)),\(Int(pageY))) clicks=\(ne.clickCount)"
        let now = Date().timeIntervalSince1970
        if t == .mouseMoved || t == .leftMouseDragged || t == .rightMouseDragged || t == .otherMouseDragged {
            if isTracking || now - lastMoveLog > 0.5 { lastMoveLog = now; log(desc) }
        } else { log(desc) }
        return true
    }

    override func scrollWheel(with e: NSEvent) {
        guard let get = forwardTo else { super.scrollWheel(with: e); return }
        guard let (target, wv) = get(), let cg = e.cgEvent?.copy() else { return }
        // Same screen location; point the event at the main window.
        cg.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(target.windowNumber))
        cg.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(target.windowNumber))
        guard let ne = NSEvent(cgEvent: cg) else { log("[\(catcherTag)] could not build scroll event"); return }
        wv.scrollWheel(with: ne)
        let now = Date().timeIntervalSince1970
        if now - lastScrollLog > 0.3 {
            lastScrollLog = now
            log("[\(catcherTag)] forwarded scroll dy=\(String(format: "%.1f", e.scrollingDeltaY)) newEventWindow=\(cls(ne.window)) locInWindow=(\(Int(ne.locationInWindow.x)),\(Int(ne.locationInWindow.y))) origLocInWindow=(\(Int(e.locationInWindow.x)),\(Int(e.locationInWindow.y)))")
        }
    }
}

final class ListPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

// ---------- app ----------
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    var window: NSWindow!
    var page: WKWebView!
    var accWeb: WKWebView?          // A/F: the bar's web view in the accessory
    let accessory = NSTitlebarAccessoryViewController()
    var container: AccessoryContainer!
    var attached = false
    var inFullScreen = false
    var timer: Timer?
    var syncTimer: Timer?
    var presenceItems: [NSMenuItem] = []
    var heightItems: [NSMenuItem] = []
    var clearItem: NSMenuItem!
    var outlineItem: NSMenuItem!
    var catchItem: NSMenuItem!
    // open list, as reported by JS (A, E): local rect in its web view
    var listLocal: NSRect?
    // F
    var panel: ListPanel?
    var clickMonitor: Any?
    // E
    var lastPlace = ""
    var lastVisH: CGFloat = -1
    // G
    var childWin: ListPanel?
    var dumpedAfterGrow = false
    var growGen = 0
    var growItems: [NSMenuItem] = []
    // clear background bookkeeping
    var hiddenViews: [NSView] = []
    var clearedLayers: [(CALayer, CGColor?)] = []
    var savedWin: (NSWindow, Bool, NSColor)?

    func applicationDidFinishLaunching(_ n: Notification) {
        log("=== launch pid=\(getpid()) \(cfgString()) args=\(CommandLine.arguments.dropFirst().joined(separator: " "))")
        buildMenu()
        window = NSWindow(contentRect: NSRect(x: 200, y: 200, width: 900, height: 560),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.title = "Toolbar Spike"
        window.delegate = self
        window.collectionBehavior.insert(.fullScreenPrimary)
        if config.catcher { window.titlebarSeparatorStyle = .none }
        page = makeWebView(tag: "page", html: pageHTML(), frame: window.contentView!.bounds, transparent: false,
                           state: { [weak self] in self?.onState($0, from: "page") })
        window.contentView!.addSubview(page)

        container = AccessoryContainer(frame: NSRect(x: 0, y: 0, width: 900, height: barHeight))
        container.wantsLayer = true
        container.layer?.backgroundColor = catcherColor().cgColor
        container.onWindowChange = { [weak self] in self?.containerMoved() }
        if config.catcher {
            container.forwardTo = { [weak self] in
                guard let s = self, let w = s.window, let p = s.page else { return nil }
                return (w, p)
            }
        } else {
            let acc = makeWebView(tag: "accessory", html: accessoryHTML(panelMode: config.arch == "F"), frame: container.bounds,
                                  transparent: true, state: { [weak self] in self?.onState($0, from: "accessory") })
            container.addSubview(acc)
            accWeb = acc
        }
        accessory.view = container
        accessory.layoutAttribute = .bottom
        accessory.automaticallyAdjustsSize = false
        accessory.fullScreenMinHeight = config.minHeight
        if config.presence == .always { attach() }

        if config.arch == "F" {
            clickMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] e in
                self?.clickSeen(e); return e
            }
        }
        // E: keep the page's bar on the accessory; F: drop the panel when the bar hides. 60 Hz, cheap.
        syncTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60, repeats: true) { [weak self] _ in self?.sync() }
        window.makeKeyAndOrderFront(nil)
        if CommandLine.arguments.contains("--auto") {
            NSApp.activate(ignoringOtherApps: true)
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { self.window.toggleFullScreen(nil) }
        }
    }

    func attach() {
        guard !attached else { return }
        window.addTitlebarAccessoryViewController(accessory); attached = true
        log("accessory attached")
    }
    func detach() {
        guard attached else { return }
        accessory.removeFromParent(); attached = false
        log("accessory detached")
    }

    // ----- JS state messages -----
    func onState(_ body: Any, from: String) {
        guard let d = body as? [String: Any] else { return }
        if d.keys.contains("list") {
            if let a = d["list"] as? [NSNumber], a.count == 4 {
                listLocal = NSRect(x: a[0].doubleValue, y: a[1].doubleValue, width: a[2].doubleValue, height: a[3].doubleValue)
                let host = config.catcher ? page : accWeb
                log("[\(from)] list open local=\(fmt(listLocal!)) screen=\(host.flatMap { screenTL(listLocal!, in: $0) }.map(fmt) ?? "?")")
            } else { listLocal = nil; log("[\(from)] list closed") }
            if config.nativeMenu, let l = listLocal {
                listLocal = nil
                page.evaluateJavaScript("closeList('native menu instead')")
                DispatchQueue.main.async { [weak self] in self?.popNativeMenu(at: l) }
                return
            }
            if config.pin { pinBars(listLocal != nil) }
            if config.arch == "G" { if listLocal != nil { growCatcher() } else { shrinkCatcher("list closed") } }
        }
        if let p = d["panel"] as? String {
            if p == "open", let x = d["x"] as? NSNumber, let y = d["y"] as? NSNumber {
                openPanel(at: NSPoint(x: x.doubleValue, y: y.doubleValue))
            } else { closePanel("bar asked", tellBar: false) }
        }
        if let i = d["pick"] as? NSNumber {
            log("[panel] row \(i) picked; mainWindowKey=\(window.isKeyWindow ? 1 : 0) keyWindow=\(cls(NSApp.keyWindow)) appActive=\(NSApp.isActive ? 1 : 0)")
            closePanel("row picked", tellBar: true)
        }
    }

    // ----- G: grow the catcher over the open list -----
    func frameReport(_ why: String) -> String {
        let tw = toolbarWindow(), clip = container.superview
        return "\(why): accFrame=\(fmt(container.frame)) accScreen=\(screenTL(container.bounds, in: container).map(fmt) ?? "-")"
            + " accVisible=\(screenTL(container.visibleRect, in: container).map(fmt) ?? "-")"
            + " clip=\(cls(clip)) \(clip.map { fmt($0.frame) } ?? "-") clipParent=\(clip?.superview.map { fmt($0.frame) } ?? "-")"
            + " toolbarWindow=\(tw.map { fmt(topLeft($0.frame)) } ?? "none") fullScreenMinHeight=\(Int(accessory.fullScreenMinHeight))"
            + " child=\(childWin.map { $0.isVisible ? fmt(topLeft($0.frame)) : "hidden" } ?? "none")"
    }
    @objc func nativeItem(_ sender: NSMenuItem) { log("[native menu] chose \(sender.title)") }
    func popNativeMenu(at l: NSRect) {
        let m = NSMenu(title: "shells")
        for t in ["PowerShell", "bash", "zsh", "fish", "Ubuntu (WSL)", "Command Prompt", "nushell", "ssh perfbox"] {
            let it = NSMenuItem(title: t, action: #selector(nativeItem(_:)), keyEquivalent: ""); it.target = self; m.addItem(it)
        }
        // The page is flipped (top-left origin); the list's top-left in page coordinates.
        let pt = page.isFlipped ? NSPoint(x: l.minX, y: l.minY) : NSPoint(x: l.minX, y: page.bounds.height - l.minY)
        log("[native menu] open at page \(Int(pt.x)),\(Int(pt.y)) (page flipped=\(page.isFlipped)); options \(optsDesc(NSApp.presentationOptions))")
        let chose = m.popUp(positioning: nil, at: pt, in: page)
        log("[native menu] closed, chose=\(chose)")
    }
    var savedOptions: NSApplication.PresentationOptions?
    func optsDesc(_ o: NSApplication.PresentationOptions) -> String {
        let names: [(NSApplication.PresentationOptions, String)] = [(.autoHideDock, "autoHideDock"), (.hideDock, "hideDock"),
            (.autoHideMenuBar, "autoHideMenuBar"), (.hideMenuBar, "hideMenuBar"), (.fullScreen, "fullScreen"), (.autoHideToolbar, "autoHideToolbar")]
        return "0x" + String(o.rawValue, radix: 16) + "[" + names.filter { o.contains($0.0) }.map { $0.1 }.joined(separator: ",") + "]"
    }
    func framesDesc() -> String {
        "window=\(fmt(topLeft(window.frame))) content=\(fmt(window.contentView?.frame ?? .zero)) page=\(fmt(page.frame)) tw=\(toolbarWindow().map { fmt(topLeft($0.frame)) } ?? "none")"
    }
    // H: keep the menu bar (and so the toolbar window) down while the list is open.
    func pinBars(_ on: Bool) {
        let cur = NSApp.presentationOptions
        if on {
            guard savedOptions == nil else { return }
            guard cur.contains(.fullScreen) else { log("[pin] not in full screen (options \(optsDesc(cur))), not pinning"); return }
            savedOptions = cur
            var n = cur; n.remove(.autoHideMenuBar); n.remove(.autoHideToolbar)
            log("[pin] pin: \(optsDesc(cur)) -> \(optsDesc(n)); before: \(framesDesc())")
            NSApp.presentationOptions = n
            log("[pin] pinned: now \(optsDesc(NSApp.presentationOptions)); \(framesDesc())")
        } else {
            guard let s = savedOptions else { return }
            savedOptions = nil
            log("[pin] unpin: \(optsDesc(cur)) -> \(optsDesc(s)); before: \(framesDesc())")
            NSApp.presentationOptions = s
            log("[pin] unpinned: now \(optsDesc(NSApp.presentationOptions)); \(framesDesc())")
        }
        for d in [0.3, 1.0] {
            DispatchQueue.main.asyncAfter(deadline: .now() + d) { [weak self] in
                guard let self else { return }
                log("[pin] +\(d)s: options \(self.optsDesc(NSApp.presentationOptions)); \(self.framesDesc())")
            }
        }
    }
    func setCatcherHeight(_ h: CGFloat) {
        container.setFrameSize(NSSize(width: container.frame.width, height: h))
        container.superview?.needsLayout = true
        if let tw = toolbarWindow() { (tw.contentView?.superview ?? tw.contentView)?.needsLayout = true }
        container.needsDisplay = true
    }
    func growCatcher() {
        guard let l = listLocal, let listS = screenTL(l, in: page) else { return }
        guard let tw = toolbarWindow() else {
            log("[grow] not growing: the catcher is in \(cls(container.window)) (windowed), the list is over the main window"); return
        }
        guard let accS = screenTL(container.bounds, in: container) else { return }
        // From the accessory's top (the bar's top) down to 4 pt below the list.
        let need = ceil(listS.maxY - accS.minY) + 4
        log("[grow] list open: list=\(fmt(listS)) need accessory height \(Int(need)) mode=\(config.grow); " + frameReport("before"))
        growGen += 1; let gen = growGen
        if config.grow == "child" { showChild(tw, bottomTL: accS.minY + need, why: "mode child"); afterResize("child +0", gen: gen, need: 0); return }
        setCatcherHeight(need)
        if config.grow == "minheight" { accessory.fullScreenMinHeight = need }
        log("[grow] " + frameReport("right after setting height \(Int(need))"))
        DispatchQueue.main.async { [weak self] in self?.afterResize("grow +0", gen: gen, need: 0) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in self?.afterResize("grow +300ms", gen: gen, need: need) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak self] in self?.afterResize("grow +1s", gen: gen, need: 0) }
    }
    // Logs frames, re-clears, dumps the view tree after the first grow; with need > 0, checks the grow took.
    func afterResize(_ why: String, gen: Int, need: CGFloat) {
        guard gen == growGen else { return }
        log("[grow] " + frameReport(why))
        if config.clearBg { applyClear() }
        guard let tw = toolbarWindow() else { return }
        if !dumpedAfterGrow && why.hasPrefix("grow +300ms") || !dumpedAfterGrow && why.hasPrefix("child") {
            dumpedAfterGrow = true; dumpViews(tw, why: "after the first grow (\(why))")
        }
        guard need > 0, let accS = screenTL(container.bounds, in: container) else { return }
        let vis = screenTL(container.visibleRect, in: container) ?? .zero
        let twTL = topLeft(tw.frame)
        let visOK = vis.height >= need - 1
        let twOK = twTL.maxY >= accS.minY + need - 1
        log("[grow] check: accessory visible height \(Int(vis.height)) of \(Int(need)) -> \(visOK ? "ok" : "CLIPPED"); toolbar window bottom \(Int(twTL.maxY)) needs \(Int(accS.minY + need)) -> \(twOK ? "ok" : "TOO SHORT")")
        if !(visOK && twOK) {
            log("[grow] FALLBACK: AppKit did not grow the accessory/toolbar window; shrinking it back and using a child window")
            let top = accS.minY
            setCatcherHeight(barHeight); accessory.fullScreenMinHeight = config.minHeight
            showChild(tw, bottomTL: top + need, why: "fallback")
            afterResize("child after fallback", gen: gen, need: 0)
        }
    }
    func shrinkCatcher(_ why: String) {
        hideChild(why)
        guard container.frame.height != barHeight || accessory.fullScreenMinHeight != config.minHeight else { return }
        setCatcherHeight(barHeight); accessory.fullScreenMinHeight = config.minHeight
        growGen += 1; let gen = growGen
        log("[grow] shrink (\(why)); " + frameReport("right after"))
        DispatchQueue.main.async { [weak self] in self?.afterResize("shrink +0", gen: gen, need: 0) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in self?.afterResize("shrink +300ms", gen: gen, need: 0) }
    }
    // Fallback: a transparent child window of the toolbar window, full width, from the bar's bottom
    // down to bottomTL (top-left screen y). Its view forwards the mouse to the page like the catcher.
    func showChild(_ tw: NSWindow, bottomTL: CGFloat, why: String) {
        guard let accS = screenTL(container.bounds, in: container) else { return }
        let topTL = accS.minY + barHeight
        let sh = NSScreen.screens.first?.frame.height ?? 0
        let r = NSRect(x: accS.minX, y: sh - bottomTL, width: accS.width, height: max(1, bottomTL - topTL))
        let c: ListPanel
        if let e = childWin { c = e } else {
            c = ListPanel(contentRect: r, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            c.isOpaque = false
            c.backgroundColor = catcherColor()
            c.hasShadow = false
            c.hidesOnDeactivate = false
            c.becomesKeyOnlyIfNeeded = true
            c.collectionBehavior = [.fullScreenAuxiliary, .transient, .ignoresCycle]
            let v = AccessoryContainer(frame: NSRect(origin: .zero, size: r.size))
            v.name = "child"; v.catcherTag = "child-catcher"
            v.autoresizingMask = [.width, .height]
            v.forwardTo = { [weak self] in
                guard let s = self, let w = s.window, let p = s.page else { return nil }
                return (w, p)
            }
            c.contentView = v
            childWin = c
        }
        (c.contentView as? AccessoryContainer)?.outline = container.outline
        c.level = tw.level
        c.setFrame(r, display: true)
        if c.parent !== tw { c.parent?.removeChildWindow(c); tw.addChildWindow(c, ordered: .above) }
        if !c.isVisible { c.orderFront(nil) }
        log("[child] shown (\(why)) frame=\(fmt(topLeft(c.frame))) level=\(c.level.rawValue) toolbarWindowLevel=\(tw.level.rawValue) parent=\(cls(c.parent)) onActiveSpace=\(c.isOnActiveSpace ? 1 : 0) visible=\(c.isVisible ? 1 : 0)")
    }
    func hideChild(_ why: String) {
        guard let c = childWin, c.isVisible || c.parent != nil else { return }
        c.parent?.removeChildWindow(c)
        c.orderOut(nil)
        log("[child] hidden (\(why))")
    }

    // ----- F: list panel -----
    func ensurePanel() -> ListPanel {
        if let p = panel { return p }
        let p = ListPanel(contentRect: NSRect(origin: .zero, size: listSize), styleMask: [.borderless, .nonactivatingPanel],
                          backing: .buffered, defer: false)
        p.isFloatingPanel = true
        p.level = .popUpMenu
        p.hidesOnDeactivate = true
        p.becomesKeyOnlyIfNeeded = true
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = true
        p.contentView = makeWebView(tag: "panel", html: panelListHTML, frame: NSRect(origin: .zero, size: listSize),
                                    transparent: true, firstMouse: true,
                                    state: { [weak self] in self?.onState($0, from: "panel") })
        panel = p
        return p
    }
    func openPanel(at local: NSPoint) {
        guard let host = accWeb, let hw = host.window else { return }
        let s = hw.convertPoint(toScreen: host.convert(local, to: nil))   // the list's top-left, Cocoa screen coords
        let p = ensurePanel()
        p.setFrame(NSRect(x: s.x, y: s.y - listSize.height, width: listSize.width, height: listSize.height), display: true)
        p.orderFront(nil)
        log("[panel] opened frame=\(fmt(topLeft(p.frame))) level=\(p.level.rawValue) onActiveSpace=\(p.isOnActiveSpace ? 1 : 0) host=\(cls(hw)) mainWindowKey=\(window.isKeyWindow ? 1 : 0) keyWindow=\(cls(NSApp.keyWindow))")
    }
    func closePanel(_ why: String, tellBar: Bool) {
        guard let p = panel, p.isVisible else { return }
        p.orderOut(nil)
        log("[panel] closed: \(why); mainWindowKey=\(window.isKeyWindow ? 1 : 0) keyWindow=\(cls(NSApp.keyWindow))")
        if tellBar { accWeb?.evaluateJavaScript("listClosed()") }
    }
    func clickSeen(_ e: NSEvent) {
        guard let p = panel, p.isVisible, e.window !== p else { return }
        // Clicks in the bar itself are handled by its JS (the "+" toggles, others close).
        if attached, let r = screenTL(container.visibleRect, in: container), r.contains(pointerTL()) { return }
        closePanel("click outside (window \(cls(e.window)))", tellBar: true)
    }

    // ----- sync (60 Hz) -----
    func sync() {
        var full = NSRect.zero, vis = NSRect.zero
        if attached, container.window != nil {
            // The bar is the accessory's top barHeight points (G grows the accessory below it).
            let b = container.bounds
            let band = container.isFlipped ? NSRect(x: 0, y: 0, width: b.width, height: barHeight)
                                           : NSRect(x: 0, y: b.height - barHeight, width: b.width, height: barHeight)
            full = screenTL(band, in: container) ?? .zero
            let v = container.visibleRect.intersection(band)
            vis = v.isEmpty ? .zero : (screenTL(v, in: container) ?? .zero)
        }
        if vis.height != lastVisH {
            if lastVisH <= 0 && vis.height > 0 && config.clearBg { applyClear() }   // views may be built lazily on reveal
            lastVisH = vis.height
        }
        if config.catcher {
            var s = "placeBar(0,0,0,0,0,0,0)"
            if vis.height > 0, let pg = screenTL(page.bounds, in: page) {
                let ct = max(0, vis.minY - full.minY), cb = max(0, full.maxY - vis.maxY)
                s = "placeBar(\(full.minX - pg.minX),\(full.minY - pg.minY),\(full.width),\(full.height),\(ct),\(cb),\(vis.height))"
            }
            if s != lastPlace {
                lastPlace = s
                // Before the page has loaded placeBar is undefined: forget it so the next sync resends.
                page.evaluateJavaScript(s) { [weak self] _, err in if err != nil, self?.lastPlace == s { self?.lastPlace = "" } }
            }
        }
        if config.arch == "F", vis.height <= 0 { closePanel("accessory hidden", tellBar: true) }
    }

    // ----- clear background -----
    func containerMoved() {
        DispatchQueue.main.async { if config.clearBg { self.applyClear() } }
    }
    func toolbarWindow() -> NSWindow? {
        guard attached, let w = container.window, w !== window else { return nil }
        return w
    }
    func applyClear() {
        guard let tw = toolbarWindow() else { return }
        if savedWin == nil || savedWin!.0 !== tw {
            savedWin = (tw, tw.isOpaque, tw.backgroundColor)
            tw.isOpaque = false
            tw.backgroundColor = .clear
            tw.titlebarSeparatorStyle = .none
            log("[clear] toolbar window \(cls(tw)) isOpaque=false backgroundColor=clear")
        }
        guard let root = tw.contentView?.superview ?? tw.contentView else { return }
        let pattern = try! NSRegularExpression(pattern: "Background|Effect|Glass|Backdrop|Decoration|Separator|Material")
        var newly: [String] = []
        func walk(_ v: NSView) {
            if v.isDescendant(of: container) { return }
            let n = cls(v)
            let ancestor = container.isDescendant(of: v)
            if ancestor {
                if let l = v.layer, let bg = l.backgroundColor, bg.alpha > 0 {
                    clearedLayers.append((l, bg)); l.backgroundColor = NSColor.clear.cgColor
                    newly.append("layer bg of ancestor \(n)")
                }
            } else if !v.isHidden && (v is NSVisualEffectView ||
                        pattern.firstMatch(in: n, range: NSRange(n.startIndex..., in: n)) != nil) {
                v.isHidden = true; hiddenViews.append(v); newly.append("hid \(n) \(fmt(v.frame))")
                return
            }
            v.subviews.forEach(walk)
        }
        walk(root)
        if !newly.isEmpty { log("[clear] " + newly.joined(separator: "; ")); dumpViews(tw, why: "after clear") }
    }
    func restoreClear() {
        hiddenViews.forEach { $0.isHidden = false }; hiddenViews = []
        clearedLayers.forEach { $0.0.backgroundColor = $0.1 }; clearedLayers = []
        if let (w, o, c) = savedWin { w.isOpaque = o; w.backgroundColor = c; w.titlebarSeparatorStyle = .automatic }
        savedWin = nil
        log("[clear] restored")
    }
    func dumpViews(_ w: NSWindow, why: String) {
        log("[views] \(cls(w)) \(why): isOpaque=\(w.isOpaque) bg=\(w.backgroundColor.description) alpha=\(w.alphaValue)")
        guard let root = w.contentView?.superview ?? w.contentView else { return }
        func walk(_ v: NSView, _ depth: Int) {
            let layerBg = v.layer?.backgroundColor.map { "\($0.alpha)" } ?? "-"
            var extra = ""
            if let fx = v as? NSVisualEffectView { extra = " material=\(fx.material.rawValue) blending=\(fx.blendingMode.rawValue) state=\(fx.state.rawValue)" }
            log("[views] " + String(repeating: "  ", count: depth) + "\(cls(v)) \(fmt(v.frame)) hidden=\(v.isHidden ? 1 : 0) alpha=\(v.alphaValue) opaque=\(v.isOpaque ? 1 : 0) layer=\(v.layer == nil ? 0 : 1) layerBgAlpha=\(layerBg)\(v === container ? " <== ACCESSORY" : "")\(extra)")
            if depth < 12 && !(v.isDescendant(of: container) && v !== container) { v.subviews.forEach { walk($0, depth + 1) } }
        }
        walk(root, 0)
    }

    // ----- menu -----
    func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Quit Spike", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu

        let viewItem = NSMenuItem(); main.addItem(viewItem)
        let viewMenu = NSMenu(title: "View")
        let fs = NSMenuItem(title: "Toggle Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fs.keyEquivalentModifierMask = [.control, .command]
        viewMenu.addItem(fs)
        viewItem.submenu = viewMenu

        let spikeItem = NSMenuItem(); main.addItem(spikeItem)
        let sm = NSMenu(title: "Spike")
        for (t, p) in [("Accessory always present", Presence.always), ("Accessory only in full screen", Presence.fullscreen)] {
            let it = NSMenuItem(title: t, action: #selector(setPresence(_:)), keyEquivalent: "")
            it.target = self; it.representedObject = p.rawValue; sm.addItem(it); presenceItems.append(it)
        }
        sm.addItem(.separator())
        for h in [0, 36] {
            let it = NSMenuItem(title: "fullScreenMinHeight \(h)", action: #selector(setMinHeight(_:)), keyEquivalent: "")
            it.target = self; it.tag = h; sm.addItem(it); heightItems.append(it)
        }
        sm.addItem(.separator())
        clearItem = NSMenuItem(title: "Clear the full screen toolbar background", action: #selector(toggleClear), keyEquivalent: "")
        clearItem.target = self; sm.addItem(clearItem)
        outlineItem = NSMenuItem(title: "Outline the accessory in red", action: #selector(toggleOutline), keyEquivalent: "")
        outlineItem.target = self; sm.addItem(outlineItem)
        catchItem = NSMenuItem(title: "Catcher catches the mouse (1% black instead of clear)", action: #selector(toggleCatch), keyEquivalent: "")
        catchItem.target = self; sm.addItem(catchItem)
        let dump = NSMenuItem(title: "Log the toolbar window's views", action: #selector(dumpNow), keyEquivalent: "")
        dump.target = self; sm.addItem(dump)
        if config.arch == "G" {
            sm.addItem(.separator())
            for (t, m) in [("G: grow the accessory (fall back to child window)", "accessory"),
                           ("G: grow the accessory + fullScreenMinHeight", "minheight"),
                           ("G: child window over the list", "child")] {
                let it = NSMenuItem(title: t, action: #selector(setGrow(_:)), keyEquivalent: "")
                it.target = self; it.representedObject = m; sm.addItem(it); growItems.append(it)
            }
        }
        sm.addItem(.separator())
        let mark = NSMenuItem(title: "Write marker to log", action: #selector(marker), keyEquivalent: "m")
        mark.target = self; sm.addItem(mark)
        spikeItem.submenu = sm
        NSApp.mainMenu = main
        refreshChecks()
    }
    func refreshChecks() {
        presenceItems.forEach { $0.state = ($0.representedObject as? String) == config.presence.rawValue ? .on : .off }
        heightItems.forEach { $0.state = CGFloat($0.tag) == config.minHeight ? .on : .off }
        clearItem.state = config.clearBg ? .on : .off
        outlineItem.state = (container?.outline ?? false) ? .on : .off
        catchItem.state = config.catchAlpha ? .on : .off
        growItems.forEach { $0.state = ($0.representedObject as? String) == config.grow ? .on : .off }
    }
    @objc func setGrow(_ s: NSMenuItem) {
        page.evaluateJavaScript("closeList('grow mode changed')")
        config.grow = s.representedObject as! String
        log("menu: \(cfgString())"); refreshChecks()
    }
    @objc func setPresence(_ s: NSMenuItem) {
        config.presence = Presence(rawValue: s.representedObject as! String)!; config.variant = "custom"
        if config.presence == .always || inFullScreen { attach() } else { detach() }
        log("menu: \(cfgString())"); refreshChecks()
    }
    @objc func setMinHeight(_ s: NSMenuItem) {
        config.minHeight = CGFloat(s.tag); config.variant = "custom"
        accessory.fullScreenMinHeight = config.minHeight
        log("menu: \(cfgString())"); refreshChecks()
    }
    @objc func toggleClear() {
        config.clearBg.toggle()
        if config.clearBg { applyClear() } else { restoreClear() }
        log("menu: \(cfgString())"); refreshChecks()
    }
    @objc func toggleCatch() {
        config.catchAlpha.toggle()
        container.layer?.backgroundColor = catcherColor().cgColor
        childWin?.backgroundColor = catcherColor()
        log("menu: \(cfgString())"); refreshChecks()
    }
    @objc func toggleOutline() {
        container.outline.toggle()
        (childWin?.contentView as? AccessoryContainer)?.outline = container.outline
        log("menu: outline=\(container.outline ? 1 : 0)"); refreshChecks()
    }
    @objc func dumpNow() {
        if let tw = toolbarWindow() { dumpViews(tw, why: "on request") } else { log("[views] accessory is not in a separate toolbar window (\(cls(container.window)))") }
    }
    @objc func marker() { log("---- MARKER ----") }

    // ----- full screen -----
    func windowWillEnterFullScreen(_ n: Notification) {
        log("windowWillEnterFullScreen"); inFullScreen = true
        closePanel("entering full screen", tellBar: true)
        if config.presence == .fullscreen { attach() }
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.tick() }
    }
    func windowDidEnterFullScreen(_ n: Notification) {
        log("windowDidEnterFullScreen"); dumpWindows()
        if let tw = toolbarWindow() { dumpViews(tw, why: "on entering full screen, before clear") }
        if config.clearBg { applyClear() }
    }
    func windowWillExitFullScreen(_ n: Notification) {
        log("windowWillExitFullScreen")
        closePanel("exiting full screen", tellBar: true)
        if config.arch == "G" { page.evaluateJavaScript("closeList('exiting full screen')"); shrinkCatcher("exiting full screen") }
    }
    func windowDidExitFullScreen(_ n: Notification) {
        log("windowDidExitFullScreen"); inFullScreen = false
        timer?.invalidate(); timer = nil
        hiddenViews = []; clearedLayers = []; savedWin = nil   // the toolbar window is gone
        if config.presence == .fullscreen { detach() }
    }

    func dumpWindows() {
        for w in NSApp.windows {
            log("  app window \(cls(w)) frame=\(fmt(topLeft(w.frame))) visible=\(w.isVisible) level=\(w.level.rawValue)")
        }
        log("  accessory is in \(cls(container.window))")
    }

    // One line every 100 ms in full screen: menu bar window, our own windows, pointer, accessory rect, list.
    func tick() {
        let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
        var menubar = "absent"
        var mine: [String] = []
        let pid = Int(getpid())
        for w in info {
            let owner = w[kCGWindowOwnerName as String] as? String
            let name = w[kCGWindowName as String] as? String
            var r = CGRect.zero
            if let b = w[kCGWindowBounds as String] as? NSDictionary { r = CGRect(dictionaryRepresentation: b as CFDictionary) ?? .zero }
            if owner == "Window Server" && name == "Menubar" {
                menubar = (menubar == "absent" ? "" : menubar + ",") + "y=\(Int(r.minY)) h=\(Int(r.height))"
            }
            if (w[kCGWindowOwnerPID as String] as? Int) == pid {
                mine.append("L\(w[kCGWindowLayer as String] as? Int ?? 0)\(fmt(r))")
            }
        }
        let ptr = pointerTL()
        var acc = "none"
        var inAcc = false
        if attached, let w = container.window, let vis = screenTL(container.visibleRect, in: container) {
            acc = "\(fmt(vis)) in \(cls(w))"
            inAcc = vis.height > 0 && vis.contains(ptr)
        }
        var list = "none"
        var inList = false
        if config.arch == "F" {
            if let p = panel, p.isVisible { let r = topLeft(p.frame); list = "panel\(fmt(r))"; inList = r.contains(ptr) }
        } else if let l = listLocal, let host = (config.catcher ? page : accWeb), var r = screenTL(l, in: host) {
            if config.arch == "A", let vis = screenTL(container.visibleRect, in: container) { r = r.intersection(vis) }  // clipped
            list = fmt(r); inList = r.height > 0 && r.contains(ptr)
        }
        let key = "key=\(window.isKeyWindow ? "main" : cls(NSApp.keyWindow))"
        let bar = config.catcher ? " bar=\(lastPlace.dropFirst(9).dropLast())" : ""
        var g = ""
        if config.arch == "G" {
            let tw = toolbarWindow().map { topLeft($0.frame) }
            let ch = childWin.flatMap { $0.isVisible ? topLeft($0.frame) : nil }
            g = " accH=\(Int(container.frame.height)) tw=\(tw.map(fmt) ?? "none") ptrInTW=\(tw?.contains(ptr) == true ? 1 : 0)"
                + " child=\(ch.map(fmt) ?? "none") ptrInChild=\(ch?.contains(ptr) == true ? 1 : 0)"
        }
        log("tick menubar=\(menubar) ptr=(\(Int(ptr.x)),\(Int(ptr.y))) ptrInAcc=\(inAcc ? 1 : 0) ptrInList=\(inList ? 1 : 0) \(key) list=\(list)\(bar) acc=\(acc)\(g) ourCGWindows=\(mine.joined(separator: " "))")
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
