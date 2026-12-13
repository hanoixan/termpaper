# Third-party notices

Termpaper includes the following third-party software.

## ConPTY (conpty.dll, OpenConsole.exe)

From the NuGet package `Microsoft.Windows.Console.ConPTY` 1.25.260930003,
built from https://github.com/microsoft/terminal. Shipped unmodified next to
`termpaper.exe`; see `src-tauri/conpty/README.md`.

```
MIT License

Copyright (c) Microsoft Corporation. All rights reserved.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Windows Terminal's handoff interfaces (src-tauri/handoff/)

`ITerminalHandoff.idl` from Windows Terminal (https://github.com/microsoft/terminal), and the proxy/stub
code MIDL generates from it, linked into `termpaper-handoff.dll`. MIT License, Copyright (c) Microsoft
Corporation; the license is the same as ConPTY's above.

## xterm.js

Vendored with patches in `vendor/xterm`; license in `vendor/xterm/LICENSE` (the WebGL addon's in `vendor/xterm/addon-webgl/LICENSE`).

## tao 0.37.2 and wry 0.57.2

From the Tauri project (https://github.com/tauri-apps), vendored with patches in `vendor/tao` and `vendor/wry`
(see each folder's `PATCHES.md`). tao is licensed under Apache-2.0 (`vendor/tao/LICENSE`); wry under
Apache-2.0 or MIT (`vendor/wry/LICENSE-APACHE`, `vendor/wry/LICENSE-MIT`). Copyright 2020-2023, The Tauri
Programme in the Commons Conservancy.

## The AppImage's bundled libraries (Linux AppImage only)

The AppImage carries the system libraries Termpaper runs on, taken unmodified from Ubuntu 22.04's packages
(the build machine's), so it runs where they are missing. The `.deb`, the `.rpm` and the Flatpak carry none
of them: they use the system's or the Flatpak runtime's. Each library keeps its own license. Their source
is attached to each release beside the AppImage, as `Termpaper_<version>_AppImage-sources.tar`
(https://github.com/hanoixan/termpaper/releases): `MANIFEST.tsv` names each bundled library, the Ubuntu
package it came from, and that package's source package and version, and `sources/` holds each source
package as Ubuntu published it. The AppImage may be extracted (`--appimage-extract`) and any of these
libraries replaced with a modified one.

- **LGPL-2.0, LGPL-2.1 or LGPL-3.0 (or later)**: WebKitGTK (libwebkit2gtk-4.1, libjavascriptcoregtk-4.1,
  parts also BSD-2-Clause), GTK 3 (libgtk-3, libgdk-3, its input-method and print-backend modules), GLib
  (libglib-2.0, libgio-2.0, libgobject-2.0, libgmodule-2.0, the GIO modules), gdk-pixbuf (and its loaders),
  Pango, ATK, at-spi2 (libatspi, libatk-bridge-2.0), cairo (or MPL-1.1), GStreamer (libgstreamer-1.0 and
  the base libraries), libsoup 3, librsvg, libsecret, Enchant, libmanette, libgudev, colord, libproxy, Avahi
  (client and common), GnuTLS, libgcrypt, Nettle and libhogweed (or GPL-2.0-or-later), libidn2 and
  libunistring (or GPL-2.0-or-later), libtasn1, elfutils (libelf, libdw; or GPL-2.0-or-later), libsystemd,
  libudev, util-linux's libblkid and libmount, libseccomp, keyutils, dconf, libthai, libdatrie, Graphite
  (or MPL-2.0 or GPL-2.0-or-later), Hyphen (or MPL-1.1 or GPL-2.0-or-later).
- **GPL-2.0-or-later**: JBIG-KIT (libjbig), which libtiff loads.
- **MIT, X11, BSD or ISC style**: HarfBuzz (libharfbuzz-icu), libxml2, libxslt, pixman, libepoxy, libffi,
  libpsl, nghttp2, libdeflate, Brotli, WOFF2, Little CMS (liblcms2), libunwind, libevdev, libxkbcommon,
  Wayland (libwayland-cursor, -egl, -server), the X11 libraries (libXau, libXcomposite, libXcursor,
  libXdamage, libXdmcp, libXext, libXfixes, libXi, libXinerama, libXrandr, libXrender, libxcb-randr,
  -render, -shm), MIT Kerberos (libkrb5, libk5crypto, libgssapi_krb5, libkrb5support), PCRE and PCRE2,
  libwebp, libtiff, zstd, LZ4, bzip2, libbsd, libmd, libcap (or GPL-2.0), p11-kit, ORC, D-Bus's libdbus-1
  (AFL-2.1 or GPL-2.0-or-later).
- **Other permissive licenses**: ICU (libicuuc, libicui18n, libicudata: the Unicode license), libjpeg-turbo
  (IJG, BSD-3-Clause, zlib), libpng (the libpng license), CUPS (libcups: Apache-2.0 with its exceptions),
  libselinux and SQLite (public domain), XZ's liblzma (public domain), libatomic (GPL-3.0 with the GCC
  Runtime Library Exception).

The copyright notices and full license texts are in each package's `/usr/share/doc/<package>/copyright`
on Ubuntu 22.04, and the AppImage carries them in its own `usr/share/doc`.

## Noto Sans Symbols 2 (src/fonts/termpaper-symbols.woff)

From Noto (https://github.com/notofonts/symbols), Debian's `fonts-noto-core` 20201225. Cut with
fontTools to the symbol blocks Termpaper shows (arrows, technical symbols, shapes, dingbats, Braille) and
served under the CSS family name "Termpaper Symbols".

Copyright 2010, 2012-2020 Google Inc.; 2015-2020 Google LLC. This Font Software is licensed under the SIL
Open Font License, Version 1.1:

```
PREAMBLE

The goals of the Open Font License (OFL) are to stimulate
worldwide development of collaborative font projects,
to support the font creation efforts
of academic and linguistic communities,
and to provide a free and open framework
in which fonts may be shared and improved
in partnership with others.

The OFL allows the licensed fonts to be used, studied,
modified and redistributed freely
as long as they are not sold by themselves.
The fonts, including any derivative works,
can be bundled, embedded,
redistributed and/or sold with any software
provided that any reserved names are not used
by derivative works.
The fonts and derivatives, however,
cannot be released under any other type of license.
The requirement for fonts to remain under this license
does not apply to any document
created using the fonts or their derivatives.

DEFINITIONS

"Font Software" refers to the set of files
released by the Copyright Holder(s) under this license
and clearly marked as such.
This may include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such
after the copyright statement(s).

"Original Version" refers to the collection
of Font Software components
as distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative
made by adding to, deleting, or substituting --
in part or in whole --
any of the components of the Original Version,
by changing formats
or by porting the Font Software to a new environment.

"Author" refers to any designer, engineer, programmer,
technical writer or other person
who contributed to the Font Software.

PERMISSION & CONDITIONS

Permission is hereby granted, free of charge,
to any person obtaining a copy of the Font Software,
to use, study, copy, merge, embed, modify, redistribute,
and sell modified and unmodified copies of the Font Software,
subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions,
may be sold by itself.

2) Original or Modified Versions of the Font Software
may be bundled, redistributed and/or sold with any software,
provided that each copy contains the above copyright notice
and this license.
These can be included either as stand-alone text files,
human-readable headers or in the appropriate
machine-readable metadata fields within text or binary files
as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use
the Reserved Font Name(s)
unless explicit written permission is granted
by the corresponding Copyright Holder.
This restriction only applies to the primary font name
as presented to the users.

4) The name(s) of the Copyright Holder(s)
or the Author(s) of the Font Software
shall not be used to promote,
endorse or advertise any Modified Version,
except to acknowledge the contribution(s)
of the Copyright Holder(s) and the Author(s)
or with their explicit written permission.

5) The Font Software,
modified or unmodified, in part or in whole,
must be distributed entirely under this license,
and must not be distributed under any other license.
The requirement for fonts to remain under this license
does not apply to any document
created using the Font Software.

TERMINATION

This license becomes null and void
if any of the above conditions are not met.

DISCLAIMER

THE FONT SOFTWARE IS PROVIDED "AS IS",
WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
INCLUDING BUT NOT LIMITED TO
ANY WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT.
IN NO EVENT SHALL THE COPYRIGHT HOLDER BE LIABLE
FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT,
INCIDENTAL, OR CONSEQUENTIAL DAMAGES,
WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,
ARISING FROM, OUT OF THE USE OR INABILITY TO USE
THE FONT SOFTWARE OR FROM OTHER DEALINGS IN THE FONT SOFTWARE.
```
