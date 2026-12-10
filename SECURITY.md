# Security policy

Termpaper runs web content that programs in a terminal send it, so its isolation is a security boundary: a page must not reach the system, other panes, other programs' input or the app itself beyond what the protocol grants. The design of that boundary is in the README's "Security model" and the RFC's security considerations.

## Reporting a vulnerability

Please report vulnerabilities privately, through GitHub's private vulnerability reporting: the repository's **Security** tab, then **Report a vulnerability**. Do not open a public issue for a vulnerability.

Include what you can of:

- the version or commit, and the platform (Windows, Linux distribution and desktop, macOS version);
- what an attacker controls (a program's output, a page, a file dropped on a pane, a link) and what they gain;
- steps or a proof of concept that reproduces it.

You should hear back within a week. Once a fix is ready, it ships in a release and the advisory is published with credit to you, unless you prefer otherwise.

## Supported versions

Termpaper is pre-1.0: security fixes go into the latest release only.

## In scope

- A page or program escaping its pane: reading or writing files, starting processes, reaching the network beyond what the page's content security policy allows, or reaching Tauri commands.
- A page or program typing into the shell, reading another pane's content, or posing as a prompt.
- The local command channel (`termpaper -w` / `-W`) accepting a caller that is not the same user.
- Installers or updates that can be replaced or tampered with.

Bugs in WebView2, WebKitGTK or WKWebView themselves should go to their vendors; tell us too if Termpaper can work around them.
