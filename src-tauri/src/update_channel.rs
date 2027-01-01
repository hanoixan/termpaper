//! "Include RCs" (Settings' Updates): the update offered is the latest release or release candidate,
//! whichever GitHub created last. A candidate carries its release's plain version, and its latest.json names
//! its files at that release (release-candidate.yml: promoted, the files are published unchanged), so a
//! candidate is told from a release, and from another candidate, by the commit it was built from
//! (`COMMIT`): a candidate and the release promoted from it are tags of one commit.

use std::cmp::Ordering;
use std::collections::HashMap;

use serde_json::Value;

/// The commit this program was built from (build.rs): empty when it was not known.
pub const COMMIT: &str = env!("TERMPAPER_COMMIT");

/// A GitHub release, as the releases API lists it.
#[derive(Debug, Clone, PartialEq)]
pub struct Release {
    pub tag: String,
    pub prerelease: bool,
    /// When GitHub created it (RFC 3339, UTC: ordered as text).
    pub created: String,
    /// Its latest.json's address; None if it has none.
    pub manifest: Option<String>,
}

/// `owner/repo` of the updater's endpoint (`https://github.com/owner/repo/releases/...`).
pub fn repo_of(endpoint: &str) -> Option<String> {
    let rest = endpoint.strip_prefix("https://github.com/")?;
    let mut parts = rest.split('/');
    let (owner, repo) = (parts.next()?, parts.next()?);
    (!owner.is_empty() && !repo.is_empty() && parts.next() == Some("releases"))
        .then(|| format!("{owner}/{repo}"))
}

/// The releases of the releases API's answer, drafts left out.
pub fn releases_of(json: &Value) -> Vec<Release> {
    let text = |r: &Value, k: &str| r.get(k).and_then(Value::as_str).map(str::to_string);
    json.as_array()
        .into_iter()
        .flatten()
        .filter(|r| r.get("draft").and_then(Value::as_bool) != Some(true))
        .filter_map(|r| {
            let manifest = r
                .get("assets")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .find(|a| a.get("name").and_then(Value::as_str) == Some("latest.json"))
                .and_then(|a| text(a, "browser_download_url"));
            Some(Release {
                tag: text(r, "tag_name")?,
                prerelease: r
                    .get("prerelease")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                created: text(r, "created_at")?,
                manifest,
            })
        })
        .collect()
}

/// Each tag's commit, from the tags API's answer.
pub fn commits_of(json: &Value) -> HashMap<String, String> {
    json.as_array()
        .into_iter()
        .flatten()
        .filter_map(|t| {
            let name = t.get("name")?.as_str()?;
            let sha = t.get("commit")?.get("sha")?.as_str()?;
            Some((name.to_string(), sha.to_string()))
        })
        .collect()
}

/// The release or candidate GitHub created last that has a latest.json.
pub fn newest(releases: &[Release]) -> Option<&Release> {
    releases
        .iter()
        .filter(|r| r.manifest.is_some())
        .max_by(|a, b| a.created.cmp(&b.created))
}

/// Whether `newest` (from `newest`) is later than this program, built from `commit`, whose version is
/// `order` against it (`newest`'s version compared with this one's). Built from its commit: not later.
/// A higher version: later. The same version: later if GitHub created it after the latest release of this
/// program's commit; none known (a build of no release), not later.
pub fn is_later(
    order: Ordering,
    newest: &Release,
    commit: &str,
    releases: &[Release],
    commits: &HashMap<String, String>,
) -> bool {
    let of = |r: &Release| commits.get(&r.tag).map(String::as_str);
    if !commit.is_empty() && of(newest) == Some(commit) {
        return false;
    }
    match order {
        Ordering::Greater => true,
        Ordering::Less => false,
        Ordering::Equal => {
            let mine = releases
                .iter()
                .filter(|r| !commit.is_empty() && of(r) == Some(commit))
                .map(|r| r.created.as_str())
                .max();
            mine.is_some_and(|created| newest.created.as_str() > created)
        }
    }
}

/// A file's address in latest.json (at the release `v<version>`) moved to the release `tag`: a candidate's
/// files are at its own tag until it is promoted.
pub fn at_tag(url: &str, version: &str, tag: &str) -> String {
    url.replacen(
        &format!("/releases/download/v{version}/"),
        &format!("/releases/download/{tag}/"),
        1,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn release(tag: &str, prerelease: bool, created: &str) -> Release {
        Release {
            tag: tag.into(),
            prerelease,
            created: created.into(),
            manifest: Some(format!(
                "https://github.com/o/r/releases/download/{tag}/latest.json"
            )),
        }
    }

    /// v0.3.0 promoted from rc.2 (commit b); rc.1 at commit a.
    fn world() -> (Vec<Release>, HashMap<String, String>) {
        let releases = vec![
            release("v0.3.0", false, "2026-12-28T17:00:00Z"),
            release("v0.3.0-rc.2", true, "2026-12-28T13:00:00Z"),
            release("v0.3.0-rc.1", true, "2026-12-27T10:00:00Z"),
            release("v0.2.0", false, "2026-12-16T02:00:00Z"),
        ];
        let commits = [
            ("v0.3.0", "b"),
            ("v0.3.0-rc.2", "b"),
            ("v0.3.0-rc.1", "a"),
            ("v0.2.0", "z"),
        ]
        .into_iter()
        .map(|(t, c)| (t.to_string(), c.to_string()))
        .collect();
        (releases, commits)
    }

    #[test]
    fn the_repository_is_read_from_the_endpoint() {
        assert_eq!(
            repo_of("https://github.com/hanoixan/termpaper/releases/latest/download/latest.json")
                .as_deref(),
            Some("hanoixan/termpaper")
        );
        assert_eq!(repo_of("https://example.com/latest.json"), None);
    }

    #[test]
    fn releases_and_commits_are_read_from_the_apis_answers() {
        let answer = json!([
            { "tag_name": "v0.3.0-rc.1", "prerelease": true, "draft": false, "created_at": "2026-12-28T13:08:45Z",
              "assets": [{ "name": "x.exe", "browser_download_url": "u1" }, { "name": "latest.json", "browser_download_url": "u2" }] },
            { "tag_name": "v0.4.0", "prerelease": false, "draft": true, "created_at": "2026-12-29T00:00:00Z", "assets": [] },
            { "tag_name": "v0.2.0", "prerelease": false, "draft": false, "created_at": "2026-12-16T02:36:43Z", "assets": [] },
        ]);
        assert_eq!(
            releases_of(&answer),
            vec![
                Release {
                    tag: "v0.3.0-rc.1".into(),
                    prerelease: true,
                    created: "2026-12-28T13:08:45Z".into(),
                    manifest: Some("u2".into())
                },
                Release {
                    tag: "v0.2.0".into(),
                    prerelease: false,
                    created: "2026-12-16T02:36:43Z".into(),
                    manifest: None
                },
            ]
        );
        let tags = json!([{ "name": "v0.3.0", "commit": { "sha": "d1" } }, { "name": "v0.2.0", "commit": { "sha": "2b" } }]);
        let commits = commits_of(&tags);
        assert_eq!(commits.get("v0.3.0").map(String::as_str), Some("d1"));
        assert_eq!(commits.len(), 2);
    }

    #[test]
    fn the_newest_is_the_one_created_last_with_a_latest_json() {
        let (mut releases, _) = world();
        assert_eq!(newest(&releases).unwrap().tag, "v0.3.0");
        releases.push(release("v0.3.1-rc.1", true, "2026-12-30T00:00:00Z"));
        assert_eq!(newest(&releases).unwrap().tag, "v0.3.1-rc.1");
        releases.last_mut().unwrap().manifest = None;
        assert_eq!(newest(&releases).unwrap().tag, "v0.3.0");
        assert_eq!(newest(&[]), None);
    }

    #[test]
    fn a_higher_version_is_later_and_a_lower_one_is_not() {
        let (releases, commits) = world();
        let rc = &releases[1];
        assert!(is_later(Ordering::Greater, rc, "z", &releases, &commits));
        assert!(!is_later(Ordering::Less, rc, "z", &releases, &commits));
    }

    #[test]
    fn the_same_commit_is_not_later_whatever_its_tag() {
        let (releases, commits) = world();
        // rc.2 installed; v0.3.0 is rc.2 promoted.
        assert!(!is_later(
            Ordering::Equal,
            &releases[0],
            "b",
            &releases,
            &commits
        ));
        assert!(!is_later(
            Ordering::Greater,
            &releases[0],
            "b",
            &releases,
            &commits
        ));
    }

    #[test]
    fn the_same_version_is_later_when_created_after_this_commits_release() {
        let (releases, commits) = world();
        // rc.1 installed (commit a): rc.2, and v0.3.0 made from it, are later.
        assert!(is_later(
            Ordering::Equal,
            &releases[1],
            "a",
            &releases,
            &commits
        ));
        assert!(is_later(
            Ordering::Equal,
            &releases[0],
            "a",
            &releases,
            &commits
        ));
        // rc.2 installed: rc.1 is not.
        assert!(!is_later(
            Ordering::Equal,
            &releases[2],
            "b",
            &releases,
            &commits
        ));
    }

    #[test]
    fn the_same_version_from_no_known_release_is_not_later() {
        let (releases, commits) = world();
        assert!(!is_later(
            Ordering::Equal,
            &releases[0],
            "",
            &releases,
            &commits
        ));
        assert!(!is_later(
            Ordering::Equal,
            &releases[0],
            "c0ffee",
            &releases,
            &commits
        ));
    }

    #[test]
    fn a_candidates_files_are_fetched_from_its_own_tag() {
        assert_eq!(
            at_tag(
                "https://github.com/o/r/releases/download/v0.3.0/Termpaper_0.3.0_x64-setup.exe",
                "0.3.0",
                "v0.3.0-rc.2"
            ),
            "https://github.com/o/r/releases/download/v0.3.0-rc.2/Termpaper_0.3.0_x64-setup.exe"
        );
        // Not at that release: left as it is.
        assert_eq!(
            at_tag("https://example.com/a.exe", "0.3.0", "v0.3.0-rc.2"),
            "https://example.com/a.exe"
        );
    }
}
