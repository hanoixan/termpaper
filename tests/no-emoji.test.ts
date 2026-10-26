// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'generated' ? [] : sources(path);
    return /\.(ts|css|html)$/.test(name) ? [path] : [];
  });
}

/** A character a system may have no font for: one drawn as an emoji (Linux without a colour emoji font draws nothing). */
const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}️/u;

/** The source's text with its \u escapes written out, as the page would get them. */
function unescaped(text: string): string {
  return text.replace(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/g, (_, long: string | undefined, short: string | undefined) =>
    String.fromCodePoint(parseInt(long ?? short!, 16)));
}

describe('the UI', () => {
  it('draws no emoji: its icons are its own SVG, which need no font', () => {
    const found: string[] = [];
    for (const file of [...sources(join(root, 'src')), join(root, 'index.html')]) {
      unescaped(readFileSync(file, 'utf8')).split('\n').forEach((line, i) => {
        // Comments may name one.
        const code = line.replace(/^\s*(\/\*|\*|\/\/).*$/, '').replace(/\/\*.*?\*\/|\/\/.*$/g, '');
        const m = EMOJI.exec(code);
        if (m) found.push(`${relative(root, file)}:${i + 1}: ${m[0]}`);
      });
    }
    expect(found).toEqual([]);
  });
});
