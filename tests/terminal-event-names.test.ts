// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { TERMINAL_EVENTS } from '../src/protocol/channel';

// The terminal's own events carry an @ (RFC 7.2.1: @loaded, @placed, @drop, @frame-error). A program that
// listens for one by its bare name never hears it: the line-feed-placement check's probe listened for
// "placed" after the rename and its handler was never called.
const root = join(__dirname, '..');
const folders = ['examples', 'harness/checks/assets', 'clients/python/tests', 'clients/c/tests'];
// The event's name is the call's first string (Python's on("@placed", ...), C's termpaper_on(tp, 0, "@loaded",
// cb, "tag")): a later one is a tag.
const bare = Object.values(TERMINAL_EVENTS).map((name) => name.slice(1));
const listen = new RegExp(`(?:\\.on|_on|\\bon)\\(([^()"']*?)["'](${bare.join('|')})["']`, 'g');

function sources(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  return entries.flatMap((name) => {
    const path = join(dir, name);
    if (['node_modules', 'out', '__pycache__'].includes(name)) return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(py|c|h|js|mjs|ts)$/.test(name) ? [path] : [];
  });
}

describe("programs listen for the terminal's events by their @ names", () => {
  it('has the four terminal events, each with an @', () => {
    expect(bare.sort()).toEqual(['drop', 'frame-error', 'loaded', 'placed']);
  });

  it('no example, harness program or client test listens for one by its bare name', () => {
    const found: string[] = [];
    for (const folder of folders) {
      for (const file of sources(join(root, folder))) {
        const text = readFileSync(file, 'utf8');
        for (const match of text.matchAll(listen)) {
          const line = text.slice(0, match.index).split('\n').length;
          found.push(`${relative(root, file).replace(/\\/g, '/')}:${line}: "${match[2]}" (the terminal sends "@${match[2]}")`);
        }
      }
    }
    expect(found).toEqual([]);
  });
});
