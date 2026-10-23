//! The macOS and Linux screen captures, checked (spec 6.3). Run by
//! scripts/check-capture-macos.sh and scripts/check-capture-wsl.sh: opens a
//! transparent window with known content, captures it as Termpaper does
//! (termpaper_lib::capture), and prints one JSON line per check with the alpha
//! found and the time taken. Exits with the number of checks that failed.

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn main() {
    println!("capture_check runs on macOS and Linux; on Windows the GPU self-test checks screen capture.");
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn main() {
    checks::run();
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod checks {
    use std::cell::RefCell;
    use std::rc::Rc;
    use std::time::{Duration, Instant};
    use tao::event_loop::{ControlFlow, EventLoopBuilder};
    use tao::window::WindowBuilder;
    use termpaper_lib::capture::Rect;

    /// A "terminal" behind everything, which a capture must hide, and boxes of known colour and alpha.
    const PAGE: &str = r#"<!doctype html><html><head><style>
      html, body { margin: 0; background: transparent; }
      #terminal { position: fixed; inset: 0; background: rgb(30, 30, 46); }
      .box { position: absolute; width: 100px; height: 50px; }
      #half { left: 20px; top: 20px; background: rgba(255, 0, 0, 0.5); }
      #solid { left: 140px; top: 20px; background: rgb(0, 200, 0); }
      #below { left: 20px; top: 3000px; background: rgba(0, 255, 255, 0.5); }
      #gl { position: absolute; left: 260px; top: 20px; }
      html.termpaper-capturing body * { visibility: hidden !important; }
      html.termpaper-capturing [data-termpaper-capture] { visibility: visible !important; }
    </style></head><body>
      <div id="terminal"></div>
      <div class="box" id="half" data-termpaper-capture></div>
      <div class="box" id="solid" data-termpaper-capture></div>
      <div class="box" id="below" data-termpaper-capture></div>
      <canvas id="gl" width="100" height="50" data-termpaper-capture></canvas>
      <script>
        const gl = document.getElementById('gl').getContext('webgl');
        gl.clearColor(0, 0, 1, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      </script></body></html>"#;

    struct Check {
        name: &'static str,
        /// The area captured (macOS; Linux captures the viewport or the whole document).
        #[cfg_attr(target_os = "linux", allow(dead_code))]
        rect: Rect,
        whole_document: bool,
        /// The pixel to read, in CSS pixels of the page.
        at: (f64, f64),
        alpha: (u8, u8),
    }

    fn checks() -> Vec<Check> {
        let r = |x, y, width, height| Rect {
            x,
            y,
            width,
            height,
        };
        vec![
            Check {
                name: "half-transparent box keeps its alpha",
                rect: r(20.0, 20.0, 100.0, 50.0),
                whole_document: false,
                at: (70.0, 45.0),
                alpha: (124, 132),
            },
            Check {
                name: "opaque box",
                rect: r(140.0, 20.0, 100.0, 50.0),
                whole_document: false,
                at: (190.0, 45.0),
                alpha: (255, 255),
            },
            Check {
                name: "idle WebGL canvas",
                rect: r(260.0, 20.0, 100.0, 50.0),
                whole_document: false,
                at: (310.0, 45.0),
                alpha: (255, 255),
            },
            Check {
                name: "terminal hidden during the capture",
                rect: r(0.0, 0.0, 380.0, 100.0),
                whole_document: false,
                at: (5.0, 90.0),
                alpha: (0, 0),
            },
            Check {
                name: "box below the viewport (whole document)",
                rect: r(20.0, 3000.0, 100.0, 50.0),
                whole_document: true,
                at: (70.0, 3025.0),
                alpha: (124, 132),
            },
        ]
    }

    /// The alpha at `at`, given what the PNG covers: `rect` (macOS, part of the view), or the page from (0, 0).
    fn alpha_at(
        png: &[u8],
        covers_rect: Option<Rect>,
        view_width: f64,
        at: (f64, f64),
    ) -> Result<u8, String> {
        let mut decoder = png::Decoder::new(std::io::Cursor::new(png));
        decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
        let mut reader = decoder.read_info().map_err(|e| e.to_string())?;
        let mut buf = vec![0; reader.output_buffer_size()];
        let frame = reader.next_frame(&mut buf).map_err(|e| e.to_string())?;
        if frame.color_type != png::ColorType::Rgba {
            return Err(format!("the PNG is {:?}, not RGBA", frame.color_type));
        }
        let (ox, oy, width) = match covers_rect {
            Some(r) => (r.x, r.y, r.width),
            None => (0.0, 0.0, view_width),
        };
        let scale = frame.width as f64 / width;
        let x = ((at.0 - ox) * scale) as usize;
        let y = ((at.1 - oy) * scale) as usize;
        if x >= frame.width as usize || y >= frame.height as usize {
            return Err(format!(
                "({x}, {y}) is outside the {}x{} snapshot",
                frame.width, frame.height
            ));
        }
        Ok(buf[(y * frame.width as usize + x) * 4 + 3])
    }

    pub fn run() {
        let event_loop = EventLoopBuilder::new().build();
        let window = WindowBuilder::new()
            .with_title("Termpaper capture check")
            .with_transparent(true)
            .with_inner_size(tao::dpi::LogicalSize::new(400.0, 300.0))
            .build(&event_loop)
            .expect("a window");
        #[cfg(target_os = "macos")]
        let webview = wry::WebViewBuilder::new()
            .with_html(PAGE)
            .with_transparent(true)
            .build(&window)
            .expect("a webview");
        #[cfg(target_os = "linux")]
        let webview = {
            use tao::platform::unix::WindowExtUnix;
            use wry::WebViewBuilderExtUnix;
            wry::WebViewBuilder::new()
                .with_html(PAGE)
                .with_transparent(true)
                .build_gtk(window.default_vbox().expect("a GTK box"))
                .expect("a webview")
        };
        let webview = Rc::new(webview);
        let view_width = 400.0;
        let failed = Rc::new(RefCell::new(0));
        let queue = Rc::new(RefCell::new(checks()));
        let started = Instant::now();
        let mut begun = false;
        event_loop.run(move |_, _, control_flow| {
            *control_flow = ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(20));
            // Let the page load and WebGL draw first.
            if begun || started.elapsed() < Duration::from_millis(1500) {
                return;
            }
            begun = true;
            next(webview.clone(), queue.clone(), failed.clone(), view_width);
        });
    }

    /// The checks one after another: each snapshot's callback starts the next; the last exits.
    fn next(
        webview: Rc<wry::WebView>,
        queue: Rc<RefCell<Vec<Check>>>,
        failed: Rc<RefCell<u32>>,
        view_width: f64,
    ) {
        let Some(check) = (if queue.borrow().is_empty() {
            None
        } else {
            Some(queue.borrow_mut().remove(0))
        }) else {
            let n = *failed.borrow();
            println!(
                "{}",
                serde_json::json!({ "summary": "capture_check", "failed": n })
            );
            std::process::exit(n as i32);
        };
        let began = Instant::now();
        let again = webview.clone();
        let done = move |result: Result<Vec<u8>, String>| {
            let ms = began.elapsed().as_secs_f64() * 1000.0;
            #[cfg(target_os = "macos")]
            let covers = if check.whole_document {
                None
            } else {
                Some(check.rect)
            };
            #[cfg(target_os = "linux")]
            let covers: Option<Rect> = None;
            let alpha = result.and_then(|png| alpha_at(&png, covers, view_width, check.at));
            let ok = matches!(alpha, Ok(a) if a >= check.alpha.0 && a <= check.alpha.1);
            if !ok {
                *failed.borrow_mut() += 1;
            }
            println!(
                "{}",
                serde_json::json!({
                    "check": check.name, "ok": ok, "alpha": alpha.as_ref().ok(), "error": alpha.as_ref().err(),
                    "expected": [check.alpha.0, check.alpha.1], "ms": (ms * 10.0).round() / 10.0,
                })
            );
            next(again, queue, failed, view_width);
        };
        #[cfg(target_os = "macos")]
        {
            use wry::WebViewExtMacOS;
            termpaper_lib::capture::mac::snapshot(
                &webview.webview(),
                check.rect,
                check.whole_document,
                done,
            );
        }
        #[cfg(target_os = "linux")]
        {
            use wry::WebViewExtUnix;
            termpaper_lib::capture::linux::snapshot(&webview.webview(), check.whole_document, done);
        }
    }
}
