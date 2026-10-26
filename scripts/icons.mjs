// Makes every icon of the app from art/termpaper_icon.png: `npm run icons`.
//
// Tauri's icon command scales the art to each size (Lanczos3, up to 1024 px for macOS's largest),
// and the desktop's icons are kept in src-tauri/icons: the Windows .ico (the executable, its windows
// and the taskbar), the macOS .icns (the app bundle), and the PNGs (each window's icon on Linux and
// macOS, and the Linux bundles). Its mobile and Windows Store icons are left out. A larger art file
// (1024 px square or more) put in place and this run again sharpens every icon.
//
// The PNGs and the .ico come out the same, byte for byte, from the same art; the .icns does not (Tauri
// writes its entries in no fixed order). So the .icns is replaced only when the art changed: the art's
// SHA-256 is kept beside the icons (src-tauri/icons/.art-sha256), and a run on the same art leaves the
// committed .icns as it is.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { run } from '@tauri-apps/cli';

const repo = resolve(import.meta.dirname, '..');
const art = join(repo, 'art', 'termpaper_icon.png');
const icons = join(repo, 'src-tauri', 'icons');
const KEPT = ['32x32.png', '64x64.png', '128x128.png', '128x128@2x.png', 'icon.png', 'icon.icns', 'icon.ico'];
const ART_HASH = join(icons, '.art-sha256');

const hash = createHash('sha256').update(readFileSync(art)).digest('hex');
const sameArt = existsSync(ART_HASH) && readFileSync(ART_HASH, 'utf8').trim() === hash && existsSync(join(icons, 'icon.icns'));
const copied = KEPT.filter((name) => !(sameArt && name === 'icon.icns'));

const out = mkdtempSync(join(tmpdir(), 'termpaper-icons-'));
try {
  await run(['icon', art, '--output', out], 'tauri');
  for (const name of copied) copyFileSync(join(out, name), join(icons, name));
  writeFileSync(ART_HASH, hash + '\n');
  console.log(`src-tauri/icons: ${copied.join(', ')} from art/termpaper_icon.png${sameArt ? ' (the art is unchanged: icon.icns kept)' : ''}`);
} finally {
  rmSync(out, { recursive: true, force: true });
}
