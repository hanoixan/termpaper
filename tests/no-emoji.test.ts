// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');

function sources(dir: string): string[] {
  if (!existsSync(dir)) return [];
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

/**
 * A line without its comments: a line that is one (`//`, `/*`, ` *`), a trailing `// ...` after
 * whitespace, and an inline block comment. A `//` in a URL (`http://...`) is not a comment.
 */
function code(line: string): string {
  if (/^\s*(\/\/|\/\*|\*)/.test(line)) return '';
  return line.replace(/\/\*.*?\*\//g, '').replace(/(^|\s)\/\/\s.*$/, '');
}

/** The emoji in a file's code, by line. */
function emojiIn(text: string): { line: number; emoji: string }[] {
  const found: { line: number; emoji: string }[] = [];
  unescaped(text).split('\n').forEach((line, i) => {
    const m = EMOJI.exec(code(line));
    if (m) found.push({ line: i + 1, emoji: m[0] });
  });
  return found;
}

describe('the UI', () => {
  it('draws no emoji: its icons are its own SVG, which need no font', () => {
    const files = [...sources(join(root, 'src')), ...sources(join(root, 'public')), join(root, 'index.html')];
    const found = files.flatMap((file) => emojiIn(readFileSync(file, 'utf8')).map(({ line, emoji }) => `${relative(root, file)}:${line}: ${emoji}`));
    expect(found).toEqual([]);
  });

  it('is scanned past a URL on the line, and not in comments', () => {
    expect(emojiIn("const SVG = 'xmlns=\"http://www.w3.org/2000/svg\"'; el.textContent = '\\u{1F514}';")).toHaveLength(1);
    expect(emojiIn("img.src = 'https://example.com/a.png'; label = '\u{1F50A}';")).toHaveLength(1);
    expect(emojiIn('// a \u{1F514} in a comment')).toEqual([]);
    expect(emojiIn(' * the \u{1F50A} icon')).toEqual([]);
    expect(emojiIn('x = 1; // the \u{1F514}')).toEqual([]);
    expect(emojiIn('x = /* \u{1F514} */ 1;')).toEqual([]);
  });
});
