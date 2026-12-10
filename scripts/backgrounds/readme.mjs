// Writes backgrounds/README.html from docs/backgrounds.md: the background pages' API and efficiency guide,
// installed with the pages (in the backgrounds folder), one self-contained page that needs nothing else.
//
//   node scripts/backgrounds/readme.mjs [--check]
//
// --check changes nothing and fails when README.html is not what docs/backgrounds.md makes
// (tests/gpu-backgrounds.test.ts checks the same).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(here, '../../docs/backgrounds.md');
const target = resolve(here, '../../backgrounds/README.html');

const escape = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/**
 * A line's inline markup: code, bold, and links (a link to another of the docs becomes its text). Code
 * spans are set aside first, so what they hold is shown as it is, never read as bold or a link.
 */
const inline = (t) => {
  const spans = [];
  return escape(t)
    .replace(/`([^`]+)`/g, (_, code) => `\u0000${spans.push(`<code>${code}</code>`) - 1}\u0000`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, text, href) => (/^https?:/.test(href) ? `<a href="${href.replace(/"/g, '&quot;')}">${text}</a>` : `${text} (in Termpaper's usage guide)`))
    .replace(/\u0000(\d+)\u0000/g, (_, i) => spans[Number(i)]);
};

/** The Markdown this repository's docs use (headings, paragraphs, lists, tables, code blocks) as HTML. */
function toHtml(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let title = 'Background pages';
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (line.startsWith('```')) {
      const code = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) code.push(lines[i]);
      out.push(`<pre><code>${escape(code.join('\n'))}</code></pre>`);
      i++;
    } else if (/^#{1,6} /.test(line)) {
      const level = line.match(/^#+/)[0].length;
      const text = line.slice(level + 1);
      if (level === 1) title = text;
      out.push(`<h${level}>${inline(text)}</h${level}>`);
      i++;
    } else if (line.startsWith('|')) {
      const rows = [];
      for (; i < lines.length && lines[i].startsWith('|'); i++) rows.push(lines[i].slice(1, -1).split('|').map((c) => c.trim()));
      const body = rows.filter((r) => !r.every((c) => /^-+$/.test(c) || c === ''));
      out.push(`<table>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</table>`);
    } else if (line.startsWith('- ')) {
      const items = [];
      for (; i < lines.length && (lines[i].startsWith('- ') || lines[i].startsWith('  ')); i++) {
        if (lines[i].startsWith('- ')) items.push(lines[i].slice(2));
        else items[items.length - 1] += ` ${lines[i].trim()}`;
      }
      out.push(`<ul>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</ul>`);
    } else if (line.trim() === '') {
      i++;
    } else {
      const para = [];
      for (; i < lines.length && lines[i].trim() !== '' && !/^(#{1,6} |```|\||- )/.test(lines[i]); i++) para.push(lines[i]);
      out.push(`<p>${inline(para.join(' '))}</p>`);
    }
  }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<!-- Made from docs/backgrounds.md by scripts/backgrounds/readme.mjs: change that, not this. -->
<style>
body{margin:0 auto;max-width:52rem;padding:2rem 1.25rem;font:16px/1.55 system-ui,sans-serif;color:#1d1f23;background:#fbfbfa}
h1{font-size:1.7rem;line-height:1.25}h2{margin-top:2.2rem;font-size:1.3rem}code{font:0.9em ui-monospace,Consolas,monospace;background:#eef0f2;padding:0 0.25em;border-radius:3px}
pre{background:#eef0f2;padding:0.8rem 1rem;overflow-x:auto;border-radius:6px}pre code{padding:0;background:none}
table{border-collapse:collapse;margin:1rem 0}td{border:1px solid #d8dbe0;padding:0.35rem 0.6rem;vertical-align:top}td:first-child{white-space:nowrap;font-weight:600}
@media (prefers-color-scheme:dark){body{color:#e4e6ea;background:#16181c}code,pre{background:#24272d}td{border-color:#3a3e46}}
</style>
</head>
<body>
${out.join('\n')}
</body>
</html>
`;
}

const html = toHtml(readFileSync(source, 'utf8'));
if (process.argv.includes('--check')) {
  let now = '';
  try { now = readFileSync(target, 'utf8'); } catch { now = ''; }
  if (now.replace(/\r\n/g, '\n') !== html) {
    console.error('backgrounds/README.html is not what docs/backgrounds.md makes: run node scripts/backgrounds/readme.mjs');
    process.exitCode = 1;
  }
} else {
  writeFileSync(target, html);
  console.log('backgrounds/README.html written');
}
