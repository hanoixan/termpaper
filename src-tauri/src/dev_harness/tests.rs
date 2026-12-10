use super::*;

#[test]
fn a_png_tells_its_size() {
    let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
    png.extend_from_slice(&900u32.to_be_bytes());
    png.extend_from_slice(&600u32.to_be_bytes());
    assert_eq!(live::png_size(&png), Some((900, 600)));
    assert_eq!(live::png_size(b"GIF89a"), None);
    assert_eq!(live::png_size(&png[..20]), None);
}

#[test]
fn the_harness_variables_are_its_own() {
    for name in wire::ENV_ALL {
        assert!(is_variable(name), "{name}");
    }
    assert!(!is_variable("PATH"));
    assert!(!is_variable("TERMPAPER_PROFILE"));
}
