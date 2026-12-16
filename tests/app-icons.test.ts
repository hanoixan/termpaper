// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const tauri = resolve(__dirname, '../src-tauri');
const conf = JSON.parse(readFileSync(resolve(tauri, 'tauri.conf.json'), 'utf8'));
const icon = (name: string) => readFileSync(resolve(tauri, 'icons', name));

/** A PNG's width and height, from its header. */
function pngSize(bytes: Buffer): [number, number] {
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

describe("the app's icons (npm run icons, from art/termpaper_icon.png and, for macOS, art/termpaper_icon_macos.png)", () => {
  it('are the ones the bundles name, and each is there', () => {
    // The 256 px PNG first: Tauri takes the first listed for each window's icon on Linux, and X11 drops
    // a larger one (512 px is past GDK's property limit, so the window would have none).
    expect(conf.bundle.icon).toEqual(['icons/128x128@2x.png', 'icons/32x32.png', 'icons/64x64.png', 'icons/128x128.png', 'icons/icon.png', 'icons/icon.icns', 'icons/icon.ico']);
    for (const path of conf.bundle.icon) expect(existsSync(resolve(tauri, path)), path).toBe(true);
  });

  it('come in every size the desktops ask for', () => {
    for (const [name, size] of [['32x32.png', 32], ['64x64.png', 64], ['128x128.png', 128], ['128x128@2x.png', 256], ['icon.png', 512], ['icon-macos.png', 512]] as const) {
      expect(pngSize(icon(name)), name).toEqual([size, size]);
    }
    // Windows: the executable's, its windows' and the taskbar's, up to 256 px (0 in the directory).
    const ico = icon('icon.ico');
    const sizes = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => ico[6 + 16 * i] || 256);
    expect(sizes).toEqual(expect.arrayContaining([16, 32, 48, 256]));
    // macOS: the bundle's, up to 1024 px (ic10, 512 at 2x).
    const icns = icon('icon.icns');
    const types: string[] = [];
    for (let at = 8; at < icns.length; at += icns.readUInt32BE(at + 4)) types.push(icns.subarray(at, at + 4).toString('latin1'));
    expect(types).toEqual(expect.arrayContaining(['ic07', 'ic08', 'ic09', 'ic10']));
  });

  it('were made from the art as committed (npm run icons records the hash of each art file)', () => {
    const hash = (path: string) => createHash('sha256').update(readFileSync(resolve(tauri, '..', path))).digest('hex');
    const lines = ['art/termpaper_icon.png', 'art/termpaper_icon_macos.png'].map((path) => `${hash(path)}  ${path}`);
    expect(icon('.art-sha256').toString('utf8').trim().split('\n')).toEqual(lines);
  });

  it('are the art, not a placeholder', () => {
    // The art is not one color: its 512 px PNGs compress far less than a flat square would (about 2 KB). The
    // logo is flat shapes on a plain tile, so its macOS PNG is still only some 30 KB.
    expect(icon('icon.png').length).toBeGreaterThan(10_000);
    expect(icon('icon-macos.png').length).toBeGreaterThan(10_000);
  });
});
