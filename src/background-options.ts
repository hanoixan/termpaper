/**
 * A background webpage's options, kept per page address: its quality (the share of its render
 * resolution, 0 to 1) and the values of the settings it declares in its manifest
 * (`<script type="application/termpaper-params">`, read by background_page.rs without running the page).
 * Settings and Pane Settings show them under the page's address (`pageOptionsArea`); the page gets them,
 * with a seed, through its runtime (background-page.ts, background_page.rs `runtime`).
 *
 * - A pane's own options fall back to the window's, per address and per value (`mergePageOptions`).
 * - The seed is the window's (a hash of its label), the same in every window in screen space (413), and a
 *   pane's own page mixes in the pane's id unless the pane is in screen space (`seedOf`).
 */
import { invoke } from './invoke';
import { log } from './log';
import { wireSlider } from './slider';

/** A setting's value. */
export type ParamValue = number | string | boolean;

/** A setting a page declares. */
interface PageParam {
  id: string;
  label: string;
  type: 'range' | 'choice' | 'colour' | 'switch';
  min?: number;
  max?: number;
  step?: number;
  options?: { value: string; label: string }[];
  /** None: the page decides (as the sky guesses its place). */
  default?: ParamValue;
  /** The page follows a change as it runs; otherwise it reads the value as it starts, and is loaded again. */
  live?: boolean;
  /**
   * A range's scale: `log`, its slider even in the logarithm of its value, through `stops` (values at even
   * steps along the slider; min and max when none).
   */
  scale?: 'log';
  stops?: number[];
  /**
   * A range that is a clock's rate (the plant's growth rate): a change keeps the clock where it is, its
   * time from then on going at the new rate. The change's real time and the clock's time then are saved
   * with the value (`<id>-t0`, ms since the epoch, and `<id>-c0`, the clock's seconds), so the page's
   * clock is `c0 + (now - t0) / 1000 x rate` (the kit's `clock(id)`), and `now x rate` before any.
   */
  clock?: boolean;
}

/** The slider's positions for a logarithmic range (0 to LOG_STEPS). */
const LOG_STEPS = 1000;
/** A logarithmic range's stops: its own, or its min and max. */
const stopsOf = (p: { min?: number; max?: number; stops?: number[] }): number[] => (p.stops && p.stops.length >= 2 ? p.stops : [p.min!, p.max!]);
/**
 * The value at slider position `pos` (0 to 1000) of a logarithmic range: even in the logarithm between
 * each stop and the next; a stop within half a step snaps to it; else three significant figures.
 * @internal Exported for its tests.
 */
export function logValueAt(p: { min?: number; max?: number; stops?: number[] }, pos: number): number {
  const stops = stopsOf(p);
  const seg = Math.max(0, Math.min(stops.length - 1, pos / LOG_STEPS * (stops.length - 1)));
  const i = Math.min(stops.length - 2, Math.floor(seg));
  const a = stops[i]!, b = stops[i + 1]!;
  const v = a * Math.pow(b / a, seg - i);
  const half = Math.log(b / a) / (LOG_STEPS / (stops.length - 1)) / 2;
  for (const s of stops) if (Math.abs(Math.log(v / s)) <= half) return s;
  const digits = Math.pow(10, Math.floor(Math.log10(v)) - 2);
  return Math.round(v / digits) * digits;
}
/**
 * The slider position (0 to 1000) of `value` in a logarithmic range.
 * @internal Exported for its tests.
 */
export function logPositionOf(p: { min?: number; max?: number; stops?: number[] }, value: number): number {
  const stops = stopsOf(p);
  const v = Math.max(stops[0]!, Math.min(stops[stops.length - 1]!, value));
  let i = 0;
  while (i < stops.length - 2 && v > stops[i + 1]!) i++;
  const a = stops[i]!, b = stops[i + 1]!;
  return Math.round((i + Math.log(v / a) / Math.log(b / a)) / (stops.length - 1) * LOG_STEPS);
}
/**
 * The values to save for a clock's rate changed from `was` to `next` at real time `at` (ms), with the
 * anchors saved so far (`values`): the clock's time then, at the old rate, as the new anchor.
 * @internal Exported for its tests.
 */
export function clockAnchor(id: string, values: Record<string, ParamValue>, was: number, at: number): Record<string, number> {
  const t0 = typeof values[`${id}-t0`] === 'number' ? values[`${id}-t0`] as number : 0;
  const c0 = typeof values[`${id}-c0`] === 'number' ? values[`${id}-c0`] as number : 0;
  return { [`${id}-t0`]: at, [`${id}-c0`]: c0 + (at - t0) / 1000 * was };
}

/** What is saved for one page address. */
export interface PageOptions {
  quality?: number;
  values?: Record<string, ParamValue>;
}

/** The quality a page has until one is set: the render size the pages were made for (640 x 360). */
export const DEFAULT_QUALITY = 0.5;
/**
 * Every window's seed in screen space, where they show one picture.
 * @internal Exported for its tests.
 */
export const SCREEN_SPACE_SEED = 413;

const ID = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const isValue = (v: unknown): v is ParamValue => (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'string' || typeof v === 'boolean';

/** One address's options as saved, or null when nothing in it holds. */
function parseOptions(raw: unknown): PageOptions | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: PageOptions = {};
  if (typeof r.quality === 'number' && Number.isFinite(r.quality)) out.quality = Math.max(0, Math.min(1, r.quality));
  if (r.values && typeof r.values === 'object' && !Array.isArray(r.values)) {
    const values: Record<string, ParamValue> = {};
    for (const [k, v] of Object.entries(r.values as Record<string, unknown>)) if (ID.test(k) && isValue(v)) values[k] = typeof v === 'string' ? v.slice(0, 200) : v;
    if (Object.keys(values).length) out.values = values;
  }
  return Object.keys(out).length ? out : null;
}

/** The options of every address, as saved (settings.json, a pane's background). */
export function parsePageOptionsMap(raw: unknown): Record<string, PageOptions> {
  const out: Record<string, PageOptions> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [address, options] of Object.entries(raw as Record<string, unknown>).slice(0, 200)) {
    const parsed = parseOptions(options);
    if (address.trim() && parsed) out[address.trim()] = parsed;
  }
  return out;
}

/**
 * Whether `address` is a page once installed with Termpaper and since removed (the fractal forest, the
 * growing garden, the kelp reef): one in a `backgrounds` folder, whatever its query.
 * @internal Exported for its tests.
 */
export function removedPage(address: string): boolean {
  return /[\\/]backgrounds[\\/](fractal-forest|growing-garden|kelp-reef)\.html(?=$|[?#])/i.test(address);
}

/** The saved options without those of the removed pages' addresses (what was saved for them is dropped). */
export function withoutRemoved(map: Record<string, PageOptions>): Record<string, PageOptions> {
  return Object.fromEntries(Object.entries(map).filter(([address]) => !removedPage(address)));
}

/** The options saved for `address`. */
export function optionsOf(map: Record<string, PageOptions> | undefined, address: string): PageOptions {
  return map?.[address.trim()] ?? {};
}

/** `map` with `address`'s options as `options` (none, when they hold nothing). */
export function withOptions(map: Record<string, PageOptions> | undefined, address: string, options: PageOptions): Record<string, PageOptions> {
  const out = { ...(map ?? {}) };
  const key = address.trim();
  const kept = parseOptions(options);
  if (kept) out[key] = kept;
  else delete out[key];
  return out;
}

/** A pane's options over the window's: per address, the pane's quality or else the window's, and the window's values with the pane's over them. */
export function mergePageOptions(window: Record<string, PageOptions>, pane: Record<string, PageOptions> | undefined): Record<string, PageOptions> {
  if (!pane) return window;
  const out = { ...window };
  for (const [address, own] of Object.entries(pane)) {
    const w = window[address] ?? {};
    out[address] = { quality: own.quality ?? w.quality, values: { ...(w.values ?? {}), ...(own.values ?? {}) } };
  }
  return out;
}

/** FNV-1a's 32-bit hash of `text`, from `basis`. */
function fnv(text: string, basis = 0x811c9dc5): number {
  let h = basis >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * A page's seed: its window's (a hash of the window's label, the same each time for that window), or in
 * screen space every window's 413; a pane's own page mixes in the pane's id, unless it is in screen space.
 */
export function seedOf(label: string, pane: string | null, screen: boolean): number {
  if (screen) return SCREEN_SPACE_SEED;
  const window = fnv(label);
  return pane ? fnv(`pane:${pane}`, window) : window;
}

/**
 * The settings a manifest declares that hold (bad ones are left out), at most 32.
 * @internal Exported for its tests.
 */
export function parseManifest(raw: unknown): PageParam[] {
  if (!Array.isArray(raw)) return [];
  const out: PageParam[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, 32)) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const type = r.type === 'color' ? 'colour' : r.type;
    if (typeof r.id !== 'string' || !ID.test(r.id) || seen.has(r.id) || typeof r.label !== 'string') continue;
    if (type !== 'range' && type !== 'choice' && type !== 'colour' && type !== 'switch') continue;
    const p: PageParam = { id: r.id, label: r.label.slice(0, 80), type };
    if (type === 'range') {
      if (typeof r.min !== 'number' || typeof r.max !== 'number' || !(r.max > r.min)) continue;
      p.min = r.min;
      p.max = r.max;
      p.step = typeof r.step === 'number' && r.step > 0 ? r.step : (r.max - r.min) / 100;
      if (r.scale === 'log' && r.min > 0) {
        p.scale = 'log';
        const stops = Array.isArray(r.stops) ? r.stops.filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0) : [];
        if (stops.length >= 2 && stops.every((v, i) => i === 0 || v > stops[i - 1]!)) p.stops = stops.slice(0, 16);
      }
      if (r.clock === true) p.clock = true;
    }
    if (type === 'choice') {
      const options = Array.isArray(r.options) ? r.options.map((o) => (typeof o === 'string' ? { value: o, label: o }
        : o && typeof o === 'object' && typeof (o as { value?: unknown }).value === 'string' ? { value: (o as { value: string }).value, label: String((o as { label?: unknown }).label ?? (o as { value: string }).value) } : null)).filter((o) => !!o) : [];
      if (!options.length) continue;
      p.options = options;
    }
    if (isValue(r.default)) p.default = r.default;
    if (r.live === true) p.live = true;
    seen.add(r.id);
    out.push(p);
  }
  return out;
}

/** The query of a page's address (its parameters, which a page takes as its settings' values). */
function queryOf(address: string): URLSearchParams {
  const at = address.indexOf('?');
  return new URLSearchParams(at < 0 ? '' : address.slice(at + 1).split('#')[0]);
}

/** The manifests read, by address. */
const manifests = new Map<string, Promise<PageParam[]>>();
const known = new Map<string, PageParam[]>();

/** The settings the page at `address` declares (none for a page Termpaper cannot read, or a network one). */
function manifestOf(address: string): Promise<PageParam[]> {
  const key = address.trim();
  let read = manifests.get(key);
  if (!read) {
    read = invoke<unknown>('background_page_manifest', { source: key })
      .then((raw) => parseManifest(raw))
      .catch((e: unknown) => {
        log.warn('background', 'The background page\'s settings could not be read:', e);
        manifests.delete(key);
        return [];
      })
      .then((params) => {
        known.set(key, params);
        return params;
      });
    manifests.set(key, read);
  }
  return read;
}

/** The manifest of `address` if it has been read. */
export function knownManifest(address: string): PageParam[] | undefined {
  return known.get(address.trim());
}

/**
 * Forgets the manifest read for `address`: it is read again when next asked.
 * @internal Exported for its tests.
 */
export function forgetManifest(address: string): void {
  manifests.delete(address.trim());
  known.delete(address.trim());
}

/**
 * The options area under a webpage's address: the page's Quality, and the settings it declares, each
 * saved for the address as it changes (`save`); a double click on a slider, or Default beside a
 * setting, takes its saved value away (the page's own, or the window's in a pane). `inherited`: what
 * shows while nothing is saved (a pane's: the window's).
 */
export class PageOptionsArea {
  readonly element: HTMLElement;
  private readonly body: HTMLElement;
  private address = '';
  private params: PageParam[] = [];
  private asked = 0;
  /** What the area was last drawn for (its address, the page's settings, and the values saved). */
  private shown = '';

  constructor(
    private readonly save: (address: string, options: PageOptions) => void,
    private readonly current: (address: string) => PageOptions,
    private readonly inherited: (address: string) => PageOptions = () => ({}),
    classes = 'settings-page-options',
  ) {
    // Closed at first, as Settings' sections are: Page settings opens it.
    this.element = document.createElement('div');
    this.element.className = classes;
    const heading = document.createElement('button');
    heading.type = 'button';
    heading.className = 'settings-page-options-heading';
    heading.textContent = 'Page settings';
    heading.setAttribute('aria-expanded', 'false');
    this.body = document.createElement('div');
    this.body.className = 'settings-page-options-body';
    this.body.hidden = true;
    heading.addEventListener('click', () => {
      this.body.hidden = !this.body.hidden;
      heading.setAttribute('aria-expanded', String(!this.body.hidden));
    });
    this.element.append(heading, this.body);
    this.element.dataset.searchLabel = 'Page settings quality';
  }

  /** Shows the options of `address` (its manifest read first, once). */
  show(address: string): void {
    const key = address.trim();
    if (key !== this.address) {
      // The address set: its page is read (again: it may have changed since).
      this.address = key;
      if (key) forgetManifest(key);
      this.params = [];
      const ask = ++this.asked;
      if (key && !knownManifest(key)) {
        manifestOf(key).then((params) => {
          if (ask !== this.asked) return;
          this.params = params;
          this.render();
        }).catch((e: unknown) => log.warn('background', 'The page settings could not be shown:', e));
      }
    }
    this.render();
  }

  private render(): void {
    // A control being dragged or typed in keeps its state: it is drawn again once the panel is.
    if (this.element.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement && document.activeElement.type === 'range') return;
    const own = this.address ? this.current(this.address) : {};
    const base = this.address ? this.inherited(this.address) : {};
    // Drawn again only when what it shows has changed. The panel is shown again at every change of the
    // settings and of the window's focus, and a choice's list or a colour's dialog takes the window's focus
    // as it opens (KDE): drawn again then, the open control was thrown away and the pick never reached it.
    const shows = JSON.stringify([this.address, this.params, own, base]);
    if (shows === this.shown) return;
    this.shown = shows;
    this.body.replaceChildren();
    if (!this.address) return;
    const quality = own.quality ?? base.quality ?? DEFAULT_QUALITY;
    const qualityFrom = own.quality !== undefined ? '' : base.quality !== undefined ? " (the window's)" : ' (default)';
    this.body.appendChild(this.slider('quality', 'Quality', 0, 1, 0.01, quality, qualityFrom, (v) => `${Math.round(v * 100)}%`, (v) => this.put({ quality: v })));
    const query = queryOf(this.address);
    for (const p of this.params) {
      // What the page will have: a saved value, else the address's (its query), else the page's default.
      const fromAddress = query.get(p.id);
      const addressValue = fromAddress === null ? undefined : p.type === 'range' ? (Number.isFinite(Number(fromAddress)) ? Number(fromAddress) : undefined)
        : p.type === 'switch' ? fromAddress !== '0' && fromAddress !== 'false' : fromAddress;
      const value = own.values?.[p.id] ?? base.values?.[p.id] ?? addressValue ?? p.default;
      const set = own.values?.[p.id] !== undefined;
      const from = set ? '' : base.values?.[p.id] !== undefined ? " (the window's)" : addressValue !== undefined ? ' (from the address)' : ' (default)';
      const put = (v: ParamValue | undefined) => {
        const values = { ...(this.current(this.address).values ?? {}) };
        // A clock's rate: the clock kept where it is now (its time at the old rate the new start).
        if (p.clock && typeof value === 'number') {
          const merged = { ...(base.values ?? {}), ...values };
          const was = typeof merged[p.id] === 'number' ? merged[p.id] as number : value;
          Object.assign(values, clockAnchor(p.id, merged, was, Date.now()));
        }
        if (v === undefined) delete values[p.id];
        else values[p.id] = v;
        this.put({ values });
      };
      if (p.type === 'range' && p.scale === 'log') {
        const now = typeof value === 'number' ? value : typeof p.default === 'number' ? p.default : p.min!;
        const shown = (v: number) => (v >= 100 ? String(Math.round(v)) : String(+v.toPrecision(3)));
        this.body.appendChild(this.slider(p.id, p.label, 0, LOG_STEPS, 1, logPositionOf(p, now), from,
          (pos) => shown(logValueAt(p, pos)), (pos) => put(pos === undefined ? undefined : logValueAt(p, pos))));
      } else if (p.type === 'range') {
        const fallback = typeof p.default === 'number' ? p.default : (p.min! + p.max!) / 2;
        const decimals = Math.max(0, Math.min(4, -Math.floor(Math.log10(p.step!))));
        this.body.appendChild(this.slider(p.id, p.label, p.min!, p.max!, p.step!, typeof value === 'number' ? value : fallback, from,
          (v) => (typeof value === 'number' || set ? v.toFixed(decimals) : "the page's own"), put));
      } else {
        this.body.appendChild(this.control(p, value, set, put));
      }
    }
  }

  private put(change: PageOptions): void {
    const own = this.current(this.address);
    const next: PageOptions = { ...own, ...change };
    if ('quality' in change && change.quality === undefined) delete next.quality;
    this.save(this.address, next);
  }

  private slider(id: string, label: string, min: number, max: number, step: number, value: number, from: string, format: (v: number) => string, put: (v: number | undefined) => void): HTMLElement {
    const row = document.createElement('div');
    row.className = 'settings-block';
    row.dataset.pageOption = id;
    const labels = document.createElement('div');
    labels.className = 'settings-slider-labels';
    const name = document.createElement('span');
    name.className = 'settings-label';
    name.textContent = label;
    const shown = document.createElement('span');
    shown.className = 'settings-value';
    shown.textContent = format(value) + from;
    labels.append(name, shown);
    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'settings-slider';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    input.dataset.pageOption = id;
    input.addEventListener('input', () => {
      shown.textContent = format(Number(input.value));
      put(Number(input.value));
    });
    wireSlider(input, () => put(undefined));
    row.append(labels, input);
    return row;
  }

  private control(p: PageParam, value: ParamValue | undefined, set: boolean, put: (v: ParamValue | undefined) => void): HTMLElement {
    const row = document.createElement('div');
    row.className = 'settings-row';
    row.dataset.pageOption = p.id;
    const name = document.createElement('span');
    name.textContent = p.label;
    let input: HTMLInputElement | HTMLSelectElement;
    if (p.type === 'choice') {
      const select = document.createElement('select');
      select.className = 'settings-select';
      for (const o of p.options!) {
        const option = document.createElement('option');
        option.value = o.value;
        option.textContent = o.label;
        select.appendChild(option);
      }
      select.value = String(value ?? p.options![0]!.value);
      select.addEventListener('change', () => put(select.value));
      input = select;
    } else if (p.type === 'colour') {
      const colour = document.createElement('input');
      colour.type = 'color';
      colour.className = 'settings-color';
      colour.value = typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : '#ffffff';
      colour.addEventListener('change', () => put(colour.value));
      input = colour;
    } else {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.className = 'settings-checkbox';
      box.checked = value === true;
      box.addEventListener('change', () => put(box.checked));
      input = box;
    }
    input.dataset.pageOption = p.id;
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'settings-button settings-system';
    reset.textContent = 'Default';
    reset.disabled = !set;
    reset.addEventListener('click', () => put(undefined));
    if (p.type === 'switch') row.append(input, name, reset);
    else row.append(name, input, reset);
    return row;
  }
}
