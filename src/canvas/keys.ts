import { decimal, KeyValue, text } from '../protocol/wire';
import type { TextureOptions } from './registry';
import type { DrawMask, Scale } from './types';

interface ParsedTexture {
  t: number;
  /** The canvas id, when given; the handler resolves it to a canvas. */
  v?: number;
  keys: TextureOptions;
}

const SCALES = new Set(['fit', 'fill', 'stretch']);

/** The keys of a `td` message (RFC 9.3), or null if any is malformed. */
export function parseTexture(keys: ReadonlyMap<string, KeyValue>): ParsedTexture | null {
  const t = decimal(keys.get('t'), 0, 65535);
  if (t === undefined) return null;
  const out: TextureOptions = {};
  let v: number | undefined;
  const number = (key: string, min: number, max: number): number | null | undefined => {
    if (!keys.has(key)) return undefined;
    return decimal(keys.get(key), min, max) ?? null;
  };
  const fields: [keyof TextureOptions, string, number, number][] = [
    ['x', 'x', 0, 4096], ['y', 'y', 0, 4096], ['w', 'w', 1, 4096], ['h', 'h', 1, 4096],
    ['rows', 'r', 1, 65535], ['cols', 'c', 1, 65535],
  ];
  if (keys.has('v')) {
    v = decimal(keys.get('v'), 0, 65535);
    if (v === undefined) return null;
  }
  for (const [field, key, min, max] of fields) {
    const n = number(key, min, max);
    if (n === null) return null;
    if (n !== undefined) (out as Record<string, number>)[field] = n;
  }
  if (keys.has('g')) {
    const g = /^([1-9][0-9]{0,3})x([1-9][0-9]{0,3})$/.exec(text(keys.get('g')) ?? '');
    if (!g || Number(g[1]) * Number(g[2]) > 4096) return null;
    out.grid = [Number(g[1]), Number(g[2])];
  }
  if (keys.has('m')) {
    const mask = parseMask(keys.get('m'));
    if (!mask) return null;
    out.mask = mask;
  }
  if (keys.has('in')) {
    if (keys.get('in') !== true) return null;
    out.interactive = true;
  }
  const blend = parseBlendKeys(keys);
  if (!blend) return null;
  Object.assign(out, blend);
  return { t, v, keys: out };
}

/** The blend keys a texture shares with line feed content (RFC 9.3, 8.4): nf, tn, a, j, ed; null if one is malformed. */
export function parseBlendKeys(keys: ReadonlyMap<string, KeyValue>): Pick<TextureOptions, 'noFg' | 'tint' | 'scale' | 'justify' | 'edges'> | null {
  const out: Pick<TextureOptions, 'noFg' | 'tint' | 'scale' | 'justify' | 'edges'> = {};
  for (const [field, key] of [['noFg', 'nf'], ['tint', 'tn']] as const) {
    if (!keys.has(key)) continue;
    if (keys.get(key) !== true) return null;
    out[field] = true;
  }
  if (keys.has('a')) {
    const a = text(keys.get('a'));
    if (!a || !SCALES.has(a)) return null;
    out.scale = a as Scale;
  }
  if (keys.has('j')) {
    const j = text(keys.get('j'));
    if (!j || !/^[lcr][tcb]$/.test(j)) return null;
    out.justify = j;
  }
  if (keys.has('ed')) {
    const ed = text(keys.get('ed'));
    if (!ed || !/^[ct]{1,2}$/.test(ed)) return null;
    out.edges = ed.length === 1 ? ed + ed : ed;
  }
  return out;
}

/** m: `*`, `d`, a palette index 0–255, or `#rrggbb` (RFC 9.3). */
export function parseMask(value: KeyValue | undefined): DrawMask | null {
  const m = text(value);
  if (m === '*') return { kind: 'any' };
  if (m === 'd') return { kind: 'default' };
  const index = decimal(value, 0, 255);
  if (index !== undefined) return { kind: 'palette', index };
  if (m && /^#[0-9a-fA-F]{6}$/.test(m)) return { kind: 'rgb', rgb: parseInt(m.slice(1), 16) };
  return null;
}

/** o=<row>,<col>: signed decimals (RFC 9.4). */
export function parseOffset(value: KeyValue | undefined): [number, number] | null {
  const m = /^(-?(?:0|[1-9][0-9]{0,4})),(-?(?:0|[1-9][0-9]{0,4}))$/.exec(text(value) ?? '');
  return m ? [Number(m[1]), Number(m[2])] : null;
}
