// Makes every icon of the app from art/termpaper_icon.png: `npm run icons`.
//
// Tauri's icon command scales the art to each size (Lanczos3, up to 1024 px for macOS's largest),
// and the desktop's icons are kept in src-tauri/icons: the Windows .ico (the executable, its windows
// and the taskbar), the macOS .icns (the app bundle), and the PNGs (each window's icon on Linux and
// macOS, and the Linux bundles). Its mobile and Windows Store icons are left out. A larger art file
// (1024 px square or more) put in place and this run again sharpens every icon.
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { run } from '@tauri-apps/cli';

const repo = resolve(import.meta.dirname, '..');
const art = join(repo, 'art', 'termpaper_icon.png');
const icons = join(repo, 'src-tauri', 'icons');
const KEPT = ['32x32.png', '64x64.png', '128x128.png', '128x128@2x.png', 'icon.png', 'icon.icns', 'icon.ico'];

const out = mkdtempSync(join(tmpdir(), 'termpaper-icons-'));
try {
  await run(['icon', art, '--output', out], 'tauri');
  for (const name of KEPT) copyFileSync(join(out, name), join(icons, name));
  console.log(`src-tauri/icons: ${KEPT.join(', ')} from art/termpaper_icon.png`);
} finally {
  rmSync(out, { recursive: true, force: true });
}
