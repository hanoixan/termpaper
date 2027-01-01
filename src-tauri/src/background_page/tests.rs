#[test]
fn software_gl_is_mesa_told_to_or_no_gpu_device() {
    use super::software_gl_here;
    let none = |_: &str| None;
    let gpu = |p: &str| p == "/dev/dri/renderD128";
    let wsl = |p: &str| p == "/dev/dxg";
    let nothing = |_: &str| false;
    assert!(!software_gl_here(none, gpu));
    assert!(!software_gl_here(none, wsl));
    assert!(software_gl_here(none, nothing));
    let forced = |k: &str| (k == "LIBGL_ALWAYS_SOFTWARE").then(|| "1".to_string());
    assert!(software_gl_here(forced, gpu));
    let off = |k: &str| (k == "LIBGL_ALWAYS_SOFTWARE").then(|| "0".to_string());
    assert!(!software_gl_here(off, gpu));
    let pipe = |k: &str| (k == "GALLIUM_DRIVER").then(|| "llvmpipe".to_string());
    assert!(software_gl_here(pipe, wsl));
    let d3d = |k: &str| (k == "GALLIUM_DRIVER").then(|| "d3d12".to_string());
    assert!(!software_gl_here(d3d, wsl));
}

use super::*;

#[test]
fn the_dialogs_folder_is_plain_and_one_it_can_open() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("backgrounds");
    let dir = dir.canonicalize().unwrap();
    let plain = plain_folder(&dir);
    assert!(
        !plain.to_string_lossy().starts_with(r"\\?\"),
        "{}",
        plain.display()
    );
    if cfg!(windows) {
        assert!(
            !plain.to_string_lossy().contains('/'),
            "{}",
            plain.display()
        );
        assert_eq!(plain_folder(Path::new("C:/a/b")), PathBuf::from(r"C:\a\b"));
    }
    assert!(dialog_can_open(&plain), "{}", plain.display());
    assert!(!dialog_can_open(Path::new("no such/folder here")));
}

#[test]
fn a_page_starts_with_its_quality_values_and_seed_and_nothing_else() {
    let b: serde_json::Value = serde_json::from_str(&boot(None)).unwrap();
    // A machine with no GPU (a CI runner's virtual display) tells the page so, as it should.
    let mut expected = serde_json::json!({ "quality": 0.5, "seed": 413, "values": {} });
    if super::software_gl() {
        expected["softwareGl"] = serde_json::json!(true);
    }
    assert_eq!(b, expected);
    let given = serde_json::json!({
        "quality": 7, "seed": 5_000_000_000u64,
        "values": { "lat": 51.5, "deg": 180, "on": true, "hue": "#ff0000", "9bad": 1, "obj": { "x": 1 }, "long": "x".repeat(300) },
    });
    let b: serde_json::Value = serde_json::from_str(&boot(Some(&given))).unwrap();
    assert_eq!(b["quality"], 1.0);
    assert_eq!(b.get("software"), None);
    assert_eq!(b["seed"], 5_000_000_000u64 & 0xffff_ffff);
    assert_eq!(
        b["values"],
        serde_json::json!({ "lat": 51.5, "deg": 180, "on": true, "hue": "#ff0000" })
    );
    let r = runtime(true, &boot(Some(&given)));
    assert!(
        r.contains("termpaperParams") && r.contains("\"lat\":51.5"),
        "{r}"
    );
    // Animate without a GPU: only a true given goes through.
    let soft = serde_json::json!({ "software": true });
    let b: serde_json::Value = serde_json::from_str(&boot(Some(&soft))).unwrap();
    assert_eq!(b["software"], true);
    let not = serde_json::json!({ "software": "yes" });
    let b: serde_json::Value = serde_json::from_str(&boot(Some(&not))).unwrap();
    assert_eq!(b.get("software"), None);
}

#[test]
fn a_page_opens_now_or_in_screen_space_when_its_first_window_opened_it() {
    assert_eq!(opened_at("C:/bg/a.html", false, 1000), 1000);
    assert_eq!(opened_at("C:/bg/a.html", true, 2000), 2000);
    assert_eq!(opened_at("C:/bg/a.html", true, 5000), 2000);
    assert_eq!(opened_at("C:/bg/b.html", true, 7000), 7000);
    assert_eq!(opened_at("C:/bg/a.html", false, 9000), 9000);
    let b: serde_json::Value =
        serde_json::from_str(&boot(Some(&serde_json::json!({ "opened": 1234.0 })))).unwrap();
    assert_eq!(b["opened"], 1234.0);
    let b: serde_json::Value =
        serde_json::from_str(&boot(Some(&serde_json::json!({ "opened": "x" })))).unwrap();
    assert!(b.get("opened").is_none());
}

#[test]
fn a_page_s_settings_are_read_from_its_html_without_running_it() {
    let html = br#"<!doctype html><title>x</title><script type="application/termpaper-params">[{"id":"lat","label":"Latitude","type":"range","min":-90,"max":90}]</script><script>run()</script>"#;
    assert_eq!(manifest_in(html).unwrap()[0]["id"], "lat");
    assert_eq!(
        manifest_in(b"<!doctype html><p>none").unwrap(),
        serde_json::Value::Null
    );
    assert!(manifest_in(br#"<script type='application/termpaper-params'>[oops</script>"#).is_err());
}

#[test]
fn a_picked_page_becomes_a_file_url_the_field_takes_back() {
    let page = std::env::temp_dir().join("sky through the screen.html");
    let url = file_url(&page).unwrap();
    assert!(url.starts_with("file:///"), "{url}");
    assert!(url.ends_with("/sky%20through%20the%20screen.html"), "{url}");
    assert_eq!(
        locate(&url, None).unwrap(),
        Location::Local {
            path: page,
            query: None
        }
    );
    assert!(file_url(Path::new("relative.html")).is_err());
}

fn folder() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("termpaper-bg-{}", token(false)));
    std::fs::create_dir_all(dir.join("sub")).unwrap();
    std::fs::create_dir_all(dir.join(".secret")).unwrap();
    std::fs::write(
        dir.join("index.html"),
        "<!DOCTYPE html><html><head><title>t</title></head><body>hi</body></html>",
    )
    .unwrap();
    std::fs::write(dir.join("sub").join("a b.css"), "body{}").unwrap();
    std::fs::write(dir.join("x.svg"), "<svg xmlns='http://www.w3.org/2000/svg'><script>fetch('http://example.com/')</script></svg>").unwrap();
    std::fs::write(dir.join("w.js"), "fetch('http://example.com/')").unwrap();
    std::fs::write(dir.join(".secret").join("key"), "k").unwrap();
    std::fs::write(dir.join(".env"), "k").unwrap();
    std::fs::write(dir.join("video.webm"), (0..100u8).collect::<Vec<_>>()).unwrap();
    std::fs::canonicalize(dir).unwrap()
}

fn outside(root: &Path) -> PathBuf {
    let secret = root
        .parent()
        .unwrap()
        .join(format!("secret-{}.txt", token(false)));
    std::fs::write(&secret, "secret").unwrap();
    secret
}

fn opened(label: &str, source: &str, network: bool) -> Result<Opened, String> {
    tauri::async_runtime::block_on(open(label, source, network, None, &Broad::default()))
}

fn path_of(o: &Opened) -> String {
    o.url.strip_prefix(base()).unwrap().to_string()
}

#[test]
fn a_page_is_a_url_a_file_url_a_home_path_or_a_full_path() {
    assert!(
        matches!(locate("https://example.com/a?b=1", None), Ok(Location::Remote(u)) if u.query() == Some("b=1"))
    );
    assert!(matches!(
        locate("  HTTP://example.com ", None),
        Ok(Location::Remote(_))
    ));
    let full = if cfg!(windows) {
        r"C:\pages\bg.html"
    } else {
        "/pages/bg.html"
    };
    assert_eq!(
        locate(&format!("\"{full}\""), None),
        Ok(Location::Local {
            path: PathBuf::from(full),
            query: None
        })
    );
    let file = if cfg!(windows) {
        "file:///C:/pages/bg.html?port=1"
    } else {
        "file:///pages/bg.html?port=1"
    };
    assert_eq!(
        locate(file, None),
        Ok(Location::Local {
            path: PathBuf::from(full),
            query: Some("port=1".into())
        })
    );
    let home = std::env::temp_dir();
    assert_eq!(
        locate("~/bg/index.html", Some(&home)),
        Ok(Location::Local {
            path: home.join("bg/index.html"),
            query: None
        })
    );
    assert!(locate("~/bg/index.html", None).is_err());
    assert!(locate("", None).is_err());
    assert!(locate("pages/bg.html", None).is_err());
    assert!(locate("ftp://example.com/", None).is_err());
    assert!(locate("javascript:alert(1)", None).is_err());
    assert!(locate("http://", None).is_err());
}

#[test]
fn only_files_in_the_pages_folder_are_served_and_never_hidden_ones() {
    let root = folder();
    let secret = outside(&root);
    let name = secret.file_name().unwrap().to_str().unwrap();
    assert_eq!(resolve(&root, "index.html"), Some(root.join("index.html")));
    assert_eq!(
        resolve(&root, "sub/a%20b.css"),
        Some(root.join("sub").join("a b.css"))
    );
    for escape in [
        format!("../{name}"),
        format!("%2e%2e/{name}"),
        format!("sub/../../{name}"),
        format!("sub%2f..%2f..%2f{name}"),
        format!("..%5c{name}"),
        format!("sub\\..\\..\\{name}"),
        secret.to_string_lossy().replace('\\', "/"),
        "C:/Windows/win.ini".into(),
        "/etc/passwd".into(),
        "./index.html".into(),
        "index.html%00.png".into(),
        "index.html::$DATA".into(),
        ".secret/key".into(),
        "%2esecret/key".into(),
        ".env".into(),
        "sub".into(),
        "".into(),
        "%zz".into(),
    ] {
        assert_eq!(resolve(&root, &escape), None, "{escape}");
    }
}

#[cfg(unix)]
#[test]
fn a_link_out_of_the_folder_or_to_a_hidden_one_is_not_followed() {
    let root = folder();
    let secret = outside(&root);
    std::os::unix::fs::symlink(&secret, root.join("link.txt")).unwrap();
    assert_eq!(resolve(&root, "link.txt"), None);
    std::os::unix::fs::symlink(root.join(".secret"), root.join("plain")).unwrap();
    assert_eq!(resolve(&root, "plain/key"), None);
}

#[cfg(windows)]
#[test]
fn a_junction_out_of_the_folder_or_to_a_hidden_one_is_not_followed() {
    let root = folder();
    let out = root.parent().unwrap().join(format!("out-{}", token(false)));
    std::fs::create_dir_all(&out).unwrap();
    std::fs::write(out.join("f.txt"), "x").unwrap();
    let junction = |link: &Path, target: &Path| {
        let made = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
    };
    junction(&root.join("j"), &out);
    assert_eq!(resolve(&root, "j/f.txt"), None);
    junction(&root.join("plain"), &root.join(".secret"));
    assert_eq!(resolve(&root, "plain/key"), None);
    // A short (8.3) name of a file inside is the file, inside: served as its long name is.
    let long = root.join("a-rather-long-file-name.txt");
    std::fs::write(&long, "x").unwrap();
    let short = std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            "(New-Object -ComObject Scripting.FileSystemObject).GetFile($args[0]).ShortName",
        ])
        .arg(&long)
        .output()
        .unwrap();
    let short = String::from_utf8_lossy(&short.stdout).trim().to_string();
    if !short.is_empty() && short != "a-rather-long-file-name.txt" {
        assert_eq!(resolve(&root, &short), Some(long.clone()), "{short}");
    }
}

#[test]
fn a_page_in_a_folder_too_broad_is_refused() {
    let root = folder();
    let broad = Broad(vec![root.clone()]);
    assert!(local(&root.join("index.html"), &broad)
        .unwrap_err()
        .contains("a folder of its own"));
    assert!(local(&root.join("index.html"), &Broad::default()).is_ok());
    assert!(local(&root.join(".env"), &Broad::default()).is_err());
    // Only an HTML page: an .xhtml, .svg or .xml one would run with no runtime (never shown, its links
    // and frames not taken out).
    for other in ["x.svg", "w.js", "page.xhtml"] {
        std::fs::write(root.join(other), "x").unwrap();
        assert!(local(&root.join(other), &Broad::default())
            .unwrap_err()
            .contains("not an HTML page"));
    }
    // A drive's root, or /.
    assert!(Broad::default().covers(Path::new(if cfg!(windows) { "C:\\" } else { "/" })));
}

#[test]
fn network_off_lets_nothing_reach_the_network_and_allows_no_frames() {
    let p = offline_policy("x0");
    assert!(p.contains("connect-src 'none'"));
    assert!(p.contains("frame-src 'none'") && p.contains("child-src 'none'"));
    assert!(p.ends_with("sandbox allow-scripts"));
    assert!(p.starts_with("default-src 'none';"));
    // Every source is the page's own folder, data: or blob: (or inline): no scheme or host of the network.
    for directive in p.split(';').filter(|d| !d.trim().starts_with("sandbox")) {
        for source in directive.split_whitespace().skip(1) {
            assert!(
                source == own("x0")
                    || ["data:", "blob:"].contains(&source)
                    || source.starts_with('\''),
                "{source} in {directive}"
            );
        }
    }
    let on = online_policy("n0");
    assert!(on.contains("https:") && on.contains("wss:") && !on.contains("connect-src"));
    assert!(on.ends_with("sandbox allow-scripts"));
    assert!(wrapper_policy(&["a.example".into()]).ends_with("sandbox allow-scripts"));
}

#[test]
fn the_runtime_comes_first_after_the_doctype_and_the_bytes_stay_as_they_were() {
    let tag = runtime_tag("x1");
    let page = with_runtime(
        b"<!DOCTYPE html><HTML lang=en><Head><script>own()</script></head></html>",
        &tag,
    );
    assert!(page.starts_with(format!("<!DOCTYPE html>{tag}<HTML").as_bytes()));
    let bom = with_runtime(b"\xEF\xBB\xBF\n <!doctype html><p>hi", &tag);
    assert!(bom.starts_with(format!("\u{FEFF}\n <!doctype html>{tag}<p>").as_bytes()));
    let none = with_runtime(b"<p>hi", &tag);
    assert!(none.starts_with(tag.as_bytes()) && none.ends_with(b"<p>hi"));
    // A "<head" in a comment or a string before the real head changes nothing.
    let comment = with_runtime(
        b"<!doctype html><!-- <head> --><script>'<head>'</script>",
        &tag,
    );
    assert!(comment.starts_with(format!("<!doctype html>{tag}<!--").as_bytes()));
    // Comments and an XML prolog before the doctype: after the doctype still (no quirks mode).
    let lead = with_runtime(
        b"<?xml version=\"1.0\"?>\n<!-- a -- b -->\n<!DOCTYPE html><p>",
        &tag,
    );
    assert!(lead.starts_with(
        format!("<?xml version=\"1.0\"?>\n<!-- a -- b -->\n<!DOCTYPE html>{tag}<p>").as_bytes()
    ));
    // Not UTF-8 (Latin-1): left as it was.
    let latin = with_runtime(b"<!doctype html><meta charset=iso-8859-1><p>\xE9", &tag);
    assert!(latin.ends_with(b"<p>\xE9"));
    // Short: the page's <meta charset> stays well within the first 1024 bytes.
    assert!(tag.len() < 200, "{}", tag.len());
    assert!(runtime(true, &boot(None)).contains("RTCPeerConnection"));
    assert!(!runtime(false, &boot(None)).contains("RTCPeerConnection"));
}

#[test]
fn a_page_with_network_access_off_has_no_connecting_links_in_its_markup() {
    let page = no_hints(b"<head><LINK rel=\"PreConnect dns-prefetch\" href=//x.example><link rel=stylesheet href=a.css><p>preconnect</p>");
    assert_eq!(
            String::from_utf8(page).unwrap(),
            "<head><LINK rel=\"no-PreConnect no-dns-prefetch\" href=//x.example><link rel=stylesheet href=a.css><p>preconnect</p>"
        );
    assert!(runtime(true, &boot(None)).contains("preconnect|dns-prefetch|prerender"));
    assert!(!runtime(false, &boot(None)).contains("dns-prefetch"));
}

#[test]
fn a_page_with_network_access_off_has_no_frames_in_its_markup() {
    let page = no_hints(b"<IFRAME src=a.html></IFRAME><iframe srcdoc=x></iframe><frameset><frame></frameset><object data=a></object><embed src=b><p>iframe <iframes> <frame-x>");
    assert_eq!(
            String::from_utf8(page).unwrap(),
            "<no-IFRAME src=a.html></no-IFRAME><no-iframe srcdoc=x></no-iframe><no-frameset><no-frame></no-frameset><no-object data=a></no-object><no-embed src=b><p>iframe <iframes> <frame-x>"
        );
    // Only the markup's tags: not a script's strings, a style, a comment or an attribute's value.
    let page = no_frames(b"<script>w('<iframe>')</script><Script type=x>'<object'</SCRIPT><style>a::after{content:'<embed>'}</style><!-- <iframe> --><p data-x=\"<iframe>\" title='<frame>'>a < b</p><iframe>");
    assert_eq!(
            String::from_utf8(page).unwrap(),
            "<script>w('<iframe>')</script><Script type=x>'<object'</SCRIPT><style>a::after{content:'<embed>'}</style><!-- <iframe> --><p data-x=\"<iframe>\" title='<frame>'>a < b</p><no-iframe>"
        );
    assert!(runtime(true, &boot(None)).contains("no frames in a page with network access off"));
    assert!(
        rtc_off_script().contains("__termpaperNoHints")
            && rtc_off_script().contains("createElementNS")
    );
}

#[test]
fn frames_are_found_where_the_html_parser_finds_them() {
    let renamed = |html: &str| String::from_utf8(no_frames(html.as_bytes())).unwrap();
    // `<!-->` and `<!--->` are whole comments: the frame after them is markup.
    assert_eq!(renamed("<!--><iframe>"), "<!--><no-iframe>");
    assert_eq!(renamed("<!---><iframe>"), "<!---><no-iframe>");
    assert_eq!(renamed("<!-- x --!><iframe>"), "<!-- x --!><no-iframe>");
    assert_eq!(renamed("<!-- <iframe> -->"), "<!-- <iframe> -->");
    // A quote opens a value only after `=`: elsewhere it is part of a name or an unquoted value.
    assert_eq!(renamed("<p a\"b><iframe>"), "<p a\"b><no-iframe>");
    assert_eq!(renamed("<p a=b\"c><iframe>"), "<p a=b\"c><no-iframe>");
    assert_eq!(
        renamed("<p a = '<iframe>'><iframe>"),
        "<p a = '<iframe>'><no-iframe>"
    );
    assert_eq!(renamed("<p a=\"x>\"><iframe>"), "<p a=\"x>\"><no-iframe>");
    // Raw text: as it is, to its end tag (and not a longer name's).
    assert_eq!(
        renamed("<textarea><iframe></textarea><iframe>"),
        "<textarea><iframe></textarea><no-iframe>"
    );
    assert_eq!(
        renamed("<style><iframe></styles></style><iframe>"),
        "<style><iframe></styles></style><no-iframe>"
    );
    assert_eq!(
        renamed("<noscript><iframe></noscript><embed>"),
        "<noscript><iframe></noscript><no-embed>"
    );
    assert_eq!(renamed("<plaintext><iframe>"), "<plaintext><iframe>");
    // A script's escapes: `<!--<script>` hides a `</script>`, which then does not end it.
    assert_eq!(
        renamed("<script><!--<script></script><iframe>--></script><iframe>"),
        "<script><!--<script></script><iframe>--></script><no-iframe>"
    );
    assert_eq!(
        renamed("<script>'</scripts>'</script><iframe>"),
        "<script>'</scripts>'</script><no-iframe>"
    );
    // A frame in a frame: both renamed (the outer one's content is markup once it is no frame).
    assert_eq!(
        renamed("<iframe><iframe src=a></iframe>"),
        "<no-iframe><no-iframe src=a></no-iframe>"
    );
    // A frame's end tag, and one written in capitals with a slash.
    assert_eq!(renamed("<IFRAME/></Iframe >"), "<no-IFRAME/></no-Iframe >");
    // A declaration or an instruction is not a tag.
    assert_eq!(
        renamed("<?x <iframe ?><!DOCTYPE html><iframe>"),
        "<?x <iframe ?><!DOCTYPE html><no-iframe>"
    );
}

#[test]
fn ranges_are_read_as_asked_within_the_file() {
    assert_eq!(range("bytes=0-9", 100), Some((0, 9)));
    assert_eq!(range("bytes=90-", 100), Some((90, 99)));
    assert_eq!(range("bytes=-10", 100), Some((90, 99)));
    assert_eq!(range("bytes=50-500", 100), Some((50, 99)));
    assert_eq!(range("bytes=100-", 100), None);
    assert_eq!(range("bytes=0-1,5-6", 100), None);
    assert_eq!(range("items=0-1", 100), None);
}

#[test]
fn every_response_of_a_page_carries_its_policy() {
    let root = folder();
    let o = opened(
        "w-policy",
        &root.join("index.html").to_string_lossy(),
        false,
    )
    .unwrap();
    assert!(o.served);
    let token = path_of(&o)
        .trim_start_matches('/')
        .split('/')
        .next()
        .unwrap()
        .to_string();
    assert!(token.starts_with(OFFLINE_MARK));
    for path in [
        "index.html",
        "x.svg",
        "w.js",
        "sub/a%20b.css",
        "video.webm",
        "missing",
        RUNTIME_PATH,
    ] {
        let r = respond("w-policy", &format!("/{token}/{path}"), None);
        let policy = r
            .headers()
            .get("Content-Security-Policy")
            .map(|v| v.to_str().unwrap().to_string());
        assert_eq!(policy, Some(offline_policy(&token)), "{path}");
        assert_eq!(
            r.headers()
                .get("X-Content-Type-Options")
                .map(|v| v.to_str().unwrap()),
            Some("nosniff"),
            "{path}"
        );
    }
    let r = respond("w-policy", &format!("/{token}/x.svg"), None);
    assert_eq!(r.headers().get("Content-Type").unwrap(), "image/svg+xml");
    assert_eq!(r.headers().get("X-DNS-Prefetch-Control").unwrap(), "off");
    let page = respond("w-policy", &format!("/{token}/index.html"), None);
    let body = String::from_utf8_lossy(page.body()).to_string();
    assert!(body.starts_with(&format!("<!DOCTYPE html>{}", runtime_tag(&token))));
    assert!(
        respond("w-policy", &format!("/{token}/{RUNTIME_PATH}"), None).status() == StatusCode::OK
    );
    forget("w-policy");
}

#[test]
fn a_panes_page_is_served_to_its_window_beside_the_windows_own_and_goes_with_it() {
    let root = folder();
    let source = root.join("index.html").to_string_lossy().into_owned();
    let own = opened("w-panes", &source, false).unwrap();
    let pane = slot("w-panes", Some("p-1")).unwrap();
    let panes = opened(&pane, &source, false).unwrap();
    assert_ne!(path_of(&own), path_of(&panes));
    for o in [&own, &panes] {
        assert_eq!(
            respond("w-panes", &path_of(o), None).status(),
            StatusCode::OK
        );
        assert!(frame_allowed("w-panes", &o.url));
        // Not another window's, nor one whose label begins the same.
        assert_eq!(
            respond("w-panes-2", &path_of(o), None).status(),
            StatusCode::NOT_FOUND
        );
        assert!(!frame_allowed("w-panes-2", &o.url));
    }
    assert_eq!(slot("w", Some("a/b")), None);
    assert_eq!(slot("w", Some("")), None);
    // The pane's page closed: the window's stays.
    close(&pane);
    assert_eq!(
        respond("w-panes", &path_of(&panes), None).status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        respond("w-panes", &path_of(&own), None).status(),
        StatusCode::OK
    );
    let again = opened(&pane, &source, false).unwrap();
    forget("w-panes");
    assert_eq!(
        respond("w-panes", &path_of(&again), None).status(),
        StatusCode::NOT_FOUND
    );
    assert!(!lock().pages.keys().any(|k| of_window(k, "w-panes")));
}

#[test]
fn a_window_is_served_its_own_page_only() {
    let root = folder();
    let source = root.join("index.html");
    let o = opened("w-serve", &source.to_string_lossy(), false).unwrap();
    let path = path_of(&o);
    assert!(path.ends_with("/index.html"));
    assert_eq!(respond("w-serve", &path, None).status(), StatusCode::OK);
    // Another window, or another token, gets nothing.
    assert_eq!(
        respond("w-other", &path, None).status(),
        StatusCode::NOT_FOUND
    );
    let token = path
        .trim_start_matches('/')
        .split('/')
        .next()
        .unwrap()
        .to_string();
    assert_eq!(
        respond("w-serve", "/nottoken/index.html", None).status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        respond("w-serve", &format!("/{token}/../index.html"), None).status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        respond("w-serve", &format!("/{token}/.env"), None).status(),
        StatusCode::NOT_FOUND
    );
    // A range of a video.
    let r = respond(
        "w-serve",
        &format!("/{token}/video.webm"),
        Some("bytes=10-19"),
    );
    assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(r.body(), &(10..20u8).collect::<Vec<_>>());
    // Its frames may go to its own URLs; nothing else is let through for it.
    assert!(frame_allowed("w-serve", &o.url));
    assert!(!frame_allowed("w-serve", "http://127.0.0.1:8000/"));
    assert!(!frame_allowed("w-other", &o.url));
    // Opened again: the old token is gone; network on, the policy lets it out.
    let again = opened("w-serve", &source.to_string_lossy(), true).unwrap();
    assert_eq!(
        respond("w-serve", &path, None).status(),
        StatusCode::NOT_FOUND
    );
    let r = respond("w-serve", &path_of(&again), None);
    let policy = r
        .headers()
        .get("Content-Security-Policy")
        .unwrap()
        .to_str()
        .unwrap();
    assert!(policy.contains("https:"));
    close("w-serve");
    assert!(!frame_allowed("w-serve", &again.url));
    forget("w-serve");
}

#[test]
fn an_open_overtaken_by_a_later_one_or_a_close_changes_nothing() {
    let root = folder();
    let source = root.join("index.html").to_string_lossy().to_string();
    let broad = Broad::default();
    // An open begun, then another begun and finished before it: the first, finishing last, is dropped.
    let first = lock().next("w-race");
    let later = opened("w-race", &source, false).unwrap();
    let (page, _) = tauri::async_runtime::block_on(prepare(&source, false, None, &broad)).unwrap();
    {
        let mut w = lock();
        assert!(!w.current("w-race", first));
        if w.current("w-race", first) {
            w.pages.insert("w-race".into(), page);
        }
    }
    assert_eq!(
        respond("w-race", &path_of(&later), None).status(),
        StatusCode::OK
    );
    // A failure overtaken by a later open forgets nothing.
    let failing = lock().next("w-race");
    let good = opened("w-race", &source, false).unwrap();
    assert!(!lock().current("w-race", failing));
    assert_eq!(
        respond("w-race", &path_of(&good), None).status(),
        StatusCode::OK
    );
    // An open the user's close overtook puts nothing back.
    let before_close = lock().next("w-race");
    close("w-race");
    assert!(!lock().current("w-race", before_close));
    assert!(!lock().pages.contains_key("w-race"));
    // Through open itself: one that fails, later than a good one, removes the page only when current.
    assert!(opened("w-race", "/no/such/page.html", false).is_err());
    assert!(!lock().pages.contains_key("w-race"));
    forget("w-race");
}

#[test]
fn a_network_page_with_network_on_loads_from_its_hosts_in_the_wrapper() {
    // Nothing listens on port 9: the redirects cannot be asked, and its own host stands alone.
    let o = opened("w-wrap", "http://127.0.0.1:9/page.html?x=1", true).unwrap();
    assert!(!o.served);
    let r = respond("w-wrap", &path_of(&o), None);
    let body = String::from_utf8_lossy(r.body()).to_string();
    assert!(body.contains("src=\"http://127.0.0.1:9/page.html?x=1\""));
    assert!(!body.contains("<script"));
    assert!(body.contains("sandbox=\"allow-scripts\" "));
    let policy = r
        .headers()
        .get("Content-Security-Policy")
        .unwrap()
        .to_str()
        .unwrap();
    assert_eq!(
            policy,
            "default-src 'none'; style-src 'unsafe-inline'; frame-src http://127.0.0.1:9 https://127.0.0.1:9; sandbox allow-scripts"
        );
    assert!(frame_allowed("w-wrap", "http://127.0.0.1:9/page.html?x=1"));
    assert!(frame_allowed("w-wrap", "https://127.0.0.1:9/other"));
    assert!(!frame_allowed("w-wrap", "http://127.0.0.1:9999/"));
    assert!(!frame_allowed("w-wrap", "https://example.com/"));
    // Its redirect's host is one of its hosts too.
    if let Some(Page {
        source: Source::Wrapper { hosts, .. },
        ..
    }) = lock().pages.get_mut("w-wrap")
    {
        hosts.push("www.example.com".into());
    }
    assert!(frame_allowed("w-wrap", "https://www.example.com/"));
    // Off, a network page is never let through.
    lock().pages.get_mut("w-wrap").unwrap().network = false;
    assert!(!frame_allowed("w-wrap", "http://127.0.0.1:9/page.html?x=1"));
    forget("w-wrap");
}

#[test]
fn a_redirect_from_the_network_to_this_machine_is_refused() {
    let u = |s: &str| tauri::Url::parse(s).unwrap();
    for private in [
        "http://127.0.0.1/",
        "http://192.168.1.1/",
        "http://169.254.169.254/",
        "http://localhost:8/",
        "http://[::1]/",
        "http://10.0.0.2/",
        "http://[::ffff:127.0.0.1]/",
        "http://[::ffff:c0a8:101]/",
        "http://100.64.0.1/",
        "http://100.127.255.254/",
        "http://0.1.2.3/",
        "http://[fd00::1]/",
    ] {
        assert!(private_host(&u(private)), "{private}");
    }
    for public in [
        "https://example.com/",
        "http://8.8.8.8/",
        "http://100.128.0.1/",
        "http://[2001:4860::8888]/",
    ] {
        assert!(!private_host(&u(public)), "{public}");
    }
}

#[test]
fn a_page_on_the_network_reaches_no_local_address_by_name() {
    use reqwest::dns::Resolve;
    let lookup = |local: bool| {
        tauri::async_runtime::block_on(async move {
            Lookup { local }
                .resolve("localhost".parse().unwrap())
                .await
                .map(|a| a.count())
                .map_err(|e| e.to_string())
        })
    };
    // `localhost` is this machine: dropped unless the page's own address was local.
    assert!(lookup(false)
        .unwrap_err()
        .contains("no address on the network"));
    assert!(lookup(true).unwrap() > 0);
    assert!(tauri::async_runtime::block_on(local_address(
        &tauri::Url::parse("http://localhost:9/").unwrap()
    )));
}

#[test]
fn the_wrapper_escapes_its_url() {
    assert_eq!(
        escape_attribute("a&b'c\"d<e>"),
        "a&amp;b&#39;c&quot;d&lt;e&gt;"
    );
    let url = tauri::Url::parse("https://example.com/?a=1&b='2'").unwrap();
    let body = String::from_utf8(wrapper(&url)).unwrap();
    assert!(body.contains("?a=1&amp;b="), "{body}");
    // It hands the page the scheme its frame is given (Settings' Theme).
    assert!(body.contains("color-scheme:light dark"), "{body}");
}

#[test]
fn webrtc_is_taken_out_of_offline_pages_and_programs_pages_only() {
    let s = rtc_off_script();
    assert!(s.contains(&format!("{}/{OFFLINE_MARK}", base())));
    assert!(s.contains("about:srcdoc") && s.contains("RTCPeerConnection"));
}

#[test]
fn a_trial_kept_before_an_end_comes_back_when_the_run_goes_on() {
    use super::{end_trial_at, restore_trial_at};
    let dir = std::env::temp_dir().join(format!("termpaper-trial-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("background-trial.json");
    std::fs::write(&file, r#"{"run":"r1","source":"page.html"}"#).unwrap();
    // A restart in place ends the trial as an exit does, keeping what it was.
    let kept = end_trial_at(&file);
    assert!(!file.exists());
    // Its exec failed: this run goes on, its page still open, and so on trial again.
    restore_trial_at(&file, kept);
    assert_eq!(
        std::fs::read_to_string(&file).unwrap(),
        r#"{"run":"r1","source":"page.html"}"#
    );
    // No page was on trial: nothing comes back.
    let kept = end_trial_at(&file);
    let none = end_trial_at(&file);
    assert!(none.is_none());
    restore_trial_at(&file, none);
    assert!(!file.exists());
    drop(kept);
    let _ = std::fs::remove_dir_all(&dir);
}
