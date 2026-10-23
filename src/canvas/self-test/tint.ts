import type { SceneResult } from '../../harness/runner';
import { KEY, makeTestPane, TestPane } from './pane';
import { isBackground } from './seams';
import { channelGaps } from './pixels';
import { xtermInternals } from './xterm-internals';

const SOLID = (fill: string) => `<script>termpaper.canvas.then((c) => {
  const g = c.getContext('2d'); g.fillStyle = '${fill}'; g.fillRect(0, 0, c.width, c.height); termpaper.invalidate();
});</script>`;

const HALVES = `<script>termpaper.canvas.then((c) => {
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width / 2, c.height);
  g.fillStyle = '#000'; g.fillRect(c.width / 2, 0, c.width / 2, c.height);
  termpaper.invalidate();
});</script>`;

const osc = (body: string) => `\x1b]1338;${body}\x07`;
const centre = (pane: TestPane, col: number, row: number) =>
  pane.pixel(Math.floor((col + 0.5) * pane.cell.width), Math.floor((row + 0.5) * pane.cell.height));
const close = (a: number[], b: number[], d = 2) => channelGaps(b, a.slice(0, 3)).every((gap) => gap <= d);

function luminance([r = 0, g = 0, b = 0]: number[]): number {
  const f = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
const contrast = (a: number[], b: number[]) => {
  const [l1, l2] = [luminance(a), luminance(b)];
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
};

/** Tinted glyphs take the colour xterm gives the cell's own glyph (RFC 9.7.4). */
export async function tint(): Promise<SceneResult> {
  const pane = await makeTestPane();
  const failures: string[] = [];
  try {
    await pane.send(`cv;k=${KEY};v=1;w=16;h=16`, SOLID('#fff'));
    await pane.send(`td;k=${KEY};t=1;v=1;tn;a=stretch`);
    const sgrs = ['31', '91', '1;31', '2;32', '7;33', '38;5;208', '38;2;10;200;90'];
    let text = '';
    for (const sgr of sgrs) text += `\x1b[${sgr}m${osc(`d;k=${KEY};t=1;u=65`)}A${osc(`d;k=${KEY}`)} █\x1b[0m\r\n`;
    text += `\x1b[8m${osc(`d;k=${KEY};t=1;u=65`)}A${osc(`d;k=${KEY}`)}\x1b[0m\r\n`;
    await pane.feed(text);
    await pane.settle();
    sgrs.forEach((sgr, row) => {
      const [tinted, block] = [centre(pane, 0, row), centre(pane, 2, row)];
      if (!close(tinted, block)) failures.push(`SGR ${sgr}: tinted ${tinted.slice(0, 3)}, xterm's block ${block.slice(0, 3)}`);
    });
    const invisible = centre(pane, 0, sgrs.length);
    if (!isBackground(invisible)) failures.push(`SGR 8: ${invisible.slice(0, 3)} is not the background`);

    pane.terminal.options.minimumContrastRatio = 7;
    await pane.feed(`\x1b[${sgrs.length + 2};1H\x1b[38;2;40;40;60m${osc(`d;k=${KEY};t=1;u=65`)}A${osc(`d;k=${KEY}`)}\x1b[0m`);
    await pane.settle();
    const adjusted = centre(pane, 0, sgrs.length + 1);
    if (contrast(adjusted, [0x1e, 0x1e, 0x2e]) < 6.5) failures.push(`minimum contrast: ${adjusted.slice(0, 3)} against the background`);
  } finally {
    pane.dispose();
  }
  return { name: 'tint', passed: failures.length === 0, detail: failures.join('; ') || 'tinted glyphs match xterm\'s colours' };
}

/** Glyph textures cut from one canvas never bleed into each other (RFC 9.7.5). */
export async function glyphBleed(): Promise<SceneResult> {
  const pane = await makeTestPane();
  try {
    await pane.send(`cv;k=${KEY};v=1;w=32;h=16`, HALVES);
    await pane.send(`td;k=${KEY};t=10;v=1;g=2x1;nf;a=stretch`);
    await pane.feed(`${osc(`d;k=${KEY};t=10;u=65`)}AB${osc(`d;k=${KEY}`)}`);
    await pane.settle();
    const { width, height } = pane.cell;
    let minWhite = 255;
    let maxBlack = 0;
    for (let y = 0; y < height; y++) {
      for (const p of pane.row(y, 0, width)) minWhite = Math.min(minWhite, p[0], p[1], p[2]);
      for (const p of pane.row(y, width, 2 * width)) maxBlack = Math.max(maxBlack, p[0], p[1], p[2]);
    }
    return { name: 'glyphBleed', passed: minWhite >= 250 && maxBlack <= 5, detail: `white cell min ${minWhite}, black cell max ${maxBlack}` };
  } finally {
    pane.dispose();
  }
}

/** nf hides the glyph but keeps its underline (RFC 9.7.4). */
export async function noForeground(): Promise<SceneResult> {
  const pane = await makeTestPane();
  try {
    await pane.send(`cv;k=${KEY};v=1;w=8;h=8`, SOLID('rgb(0,128,255)'));
    await pane.send(`td;k=${KEY};t=20;v=1;nf;a=stretch`);
    await pane.feed(`${osc(`d;k=${KEY};t=20`)}XXXX${osc(`d;k=${KEY}`)}\r\n\x1b[4m${osc(`d;k=${KEY};t=20`)}XXXX${osc(`d;k=${KEY}`)}\x1b[0m`);
    await pane.settle();
    const { width, height } = pane.cell;
    let glyphPixels = 0;
    for (let y = 0; y < height; y++) for (const p of pane.row(y, 0, 4 * width)) if (!close(p, [0, 128, 255])) glyphPixels++;
    let underline = 0;
    for (let y = height; y < 2 * height; y++) for (const p of pane.row(y, 0, 4 * width)) if (!close(p, [0, 128, 255])) underline++;
    return { name: 'noForeground', passed: glyphPixels === 0 && underline > 0, detail: `glyph pixels ${glyphPixels}, underline pixels ${underline}` };
  } finally {
    pane.dispose();
  }
}

/** 260 tinted glyph cells from one animating canvas keep the renderer at display rate. */
export async function animatedGlyphs(): Promise<SceneResult> {
  const pane = await makeTestPane(64, 12);
  try {
    await pane.send(`cv;k=${KEY};v=1;w=256;h=256`, `<script>termpaper.canvas.then((c) => {
      const g = c.getContext('2d');
      const draw = (t) => { g.clearRect(0, 0, 256, 256); g.fillStyle = '#fff'; g.fillRect(0, 0, 256, (t / 4) % 256); requestAnimationFrame(draw); };
      requestAnimationFrame(draw);
    });</script>`);
    await pane.send(`td;k=${KEY};t=100;v=1;g=16x16;tn;a=stretch`);
    let text = '';
    for (let line = 0; line < 10; line++) text += `${osc(`d;k=${KEY};t=100;u=65;n=26`)}${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'}${osc(`d;k=${KEY}`)}\r\n`;
    await pane.feed(text);
    await pane.settle();
    // Every render, redraws included: Terminal.onRender skips redraw-only renders, which canvas frames are.
    let renders = 0;
    const counting = xtermInternals(pane.terminal)._renderService.onRender(() => renders++);
    await new Promise((r) => setTimeout(r, 1000));
    counting.dispose();
    return { name: 'animatedGlyphs', passed: renders >= 45, detail: `${renders} renders in 1 s` };
  } finally {
    pane.dispose();
  }
}
