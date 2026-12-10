/**
 * Settings' search (settings-panel.ts): which settings a phrase finds. A setting is found when its label
 * holds any word of the phrase, as typed (a part of a word too: "backg" finds Background), by the word's
 * stem ("colors" finds Color, "blinking" Blink), or by a synonym of it from SYNONYMS ("panel" finds Pane,
 * "picture" Image, "foreground" Color, "bar" Split). Words that say nothing alone ("the", "on", "of") are
 * left out of a phrase that has others.
 */

/**
 * The words a user may search with for those in the labels, each with the labels' words it stands for.
 * One way: a key finds what its words find; the labels' own words find themselves.
 * @internal Exported for its tests.
 */
export const SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  // Panes, splits and their bars.
  panel: ['pane'],
  bar: ['split', 'bar'],
  divider: ['split', 'pane'],
  splitter: ['split', 'pane'],
  strip: ['split'],
  header: ['bar', 'chrome', 'frame'],
  title: ['bar', 'chrome', 'frame'],
  titlebar: ['chrome', 'frame'],
  caption: ['chrome', 'frame'],
  border: ['frame'],
  decoration: ['frame'],
  // Color, as a British speller types it.
  colour: ['color'],
  foreground: ['color', 'text'],
  fg: ['color', 'text'],
  bg: ['background'],
  tint: ['temperature', 'color'],
  hue: ['temperature'],
  warmth: ['temperature'],
  warm: ['temperature'],
  cool: ['temperature'],
  vivid: ['saturation'],
  vibrance: ['saturation'],
  grey: ['saturation'],
  gray: ['saturation'],
  light: ['brightness', 'theme'],
  dark: ['brightness', 'theme'],
  appearance: ['theme'],
  scheme: ['theme', 'color'],
  dim: ['brightness'],
  theme: ['color', 'chrome'],
  accent: ['chrome'],
  // Pictures and pages.
  picture: ['image'],
  photo: ['image'],
  wallpaper: ['image', 'background'],
  img: ['image'],
  png: ['image'],
  jpg: ['image'],
  web: ['webpage'],
  page: ['webpage'],
  site: ['webpage'],
  website: ['webpage'],
  url: ['webpage'],
  html: ['webpage'],
  browse: ['webpage'],
  screensaver: ['webpage'],
  animation: ['webpage'],
  shader: ['webpage'],
  webgl: ['webpage'],
  gpu: ['webpage'],
  // Sound, for the background pages that react to it.
  music: ['sound'],
  spectrum: ['sound'],
  visualizer: ['sound'],
  visualiser: ['sound'],
  reactive: ['react', 'sound'],
  internet: ['network'],
  online: ['network'],
  monitor: ['screen space'],
  desktop: ['screen space'],
  display: ['screen space'],
  // See-through.
  transparency: ['opacity'],
  transparent: ['opacity'],
  translucent: ['opacity'],
  alpha: ['opacity'],
  glass: ['mica', 'opacity'],
  // Text.
  typeface: ['font'],
  face: ['font'],
  zoom: ['font size'],
  margin: ['padding'],
  spacing: ['padding'],
  // The cursor.
  caret: ['cursor'],
  // The cursor's styles, which are its lists' choices, not labels.
  blink: ['cursor'],
  flash: ['blink', 'cursor'],
  outline: ['outline', 'cursor'],
  block: ['cursor'],
  line: ['cursor'],
  vertical: ['cursor'],
  invisible: ['cursor'],
  faint: ['cursor'],
  // Shells and starting.
  terminal: ['shell'],
  console: ['shell'],
  cmd: ['shell'],
  bash: ['shell'],
  powershell: ['shell'],
  zsh: ['shell'],
  startup: ['start', 'launch'],
  boot: ['start', 'launch'],
  open: ['start', 'launch', 'spawn'],
  new: ['spawn'],
  restore: ['launch'],
  // Sound.
  sound: ['mute'],
  audio: ['mute', 'sound'],
  volume: ['mute'],
  silent: ['mute'],
  // Time.
  clock: ['time'],
  timestamp: ['time'],
  date: ['time'],
  modified: ['time last modified', 'change'],
  changed: ['time last modified'],
  // Sizes.
  minimum: ['min'],
  smallest: ['min'],
  even: ['equal'],
  balance: ['equal'],
  same: ['equal'],
  // Full screen mode, and previous commands.
  fullscreen: ['hide menu bar', 'maximized'],
  kiosk: ['hide menu bar'],
  autohide: ['hide menu bar'],
  menubar: ['menu bar'],
  tabbar: ['menu bar'],
  toolbar: ['menu bar'],
  maximise: ['maximized'],
  maximize: ['maximized'],
  history: ['previous commands'],
  recent: ['previous commands'],
  recall: ['previous commands'],
  // The rest.
  scrollbar: ['scroll bar'],
  scrolling: ['scroll'],
  busy: ['activity'],
  mouse: ['hover'],
  upgrade: ['update'],
  version: ['update'],
  debug: ['log'],
  logging: ['log'],
  screenshot: ['capture'],
  freeze: ['frozen', 'capture'],
  still: ['frozen'],
  permission: ['allow'],
  consent: ['allow'],
  // Allow Page Content: what programs show in a pane, and its choices (not labels).
  graphics: ['content'],
  inline: ['content'],
  canvas: ['content'],
  program: ['content'],
  prompt: ['allow'],
  ask: ['allow'],
  ignore: ['allow'],
  deny: ['allow'],
  always: ['allow'],
  // Settings > Keyboard: its Key bindings' rows are the actions; any of these finds them all.
  keyboard: ['key binding'],
  shortcut: ['key binding'],
  hotkey: ['key binding'],
  keybinding: ['key binding'],
  accelerator: ['key binding'],
  rebind: ['key binding'],
  chord: ['key binding'],
};

/** Words that find nothing alone. */
const STOP_WORDS = new Set(['a', 'an', 'and', 'at', 'by', 'for', 'in', 'is', 'it', 'of', 'on', 'or', 'the', 'to', 'with']);

/**
 * A word's stem: its plural's and verb forms' endings taken off (a light Porter-like stemmer, enough for
 * the labels' words): colors, colored, coloring → color; modified → modify; blinking → blink.
 * @internal Exported for its tests.
 */
export function stem(word: string): string {
  const w = word.toLowerCase();
  if (w.length <= 3) return w;
  if (/i(es|ed)$/.test(w) && w.length > 4) return `${w.slice(0, -3)}y`;
  let cut = w;
  if (w.endsWith('ing') && w.length > 5) cut = w.slice(0, -3);
  else if (w.endsWith('ed') && w.length > 4) cut = w.slice(0, -2);
  else if (/(s|x|z|ch|sh)es$/.test(w)) cut = w.slice(0, -2);
  else if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) cut = w.slice(0, -1);
  // A doubled last letter left by an ending: padding → padd → pad (scrolling keeps its ll: scroll).
  if (cut !== w && /([^aeiouls])\1$/.test(cut)) cut = cut.slice(0, -1);
  return cut;
}

/** A text's words, lower case. */
function words(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** A phrase as searched: its words, each with what it stands for (itself, its stem, its synonyms). */
type SearchTerms = string[][];

/** The phrase's words to search with (none for an empty phrase). */
export function searchTerms(phrase: string): SearchTerms {
  const all = words(phrase);
  const kept = all.filter((w) => !STOP_WORDS.has(w));
  return (kept.length > 0 ? kept : all).map((w) => {
    const forms = new Set([w, stem(w)]);
    for (const f of [...forms]) for (const s of SYNONYMS[f] ?? []) forms.add(s);
    return [...forms];
  });
}

/** Whether a label is found by the terms: it holds any of them, as typed, by its stem or by a synonym. */
export function labelMatches(label: string, terms: SearchTerms): boolean {
  if (terms.length === 0) return true;
  const text = label.toLowerCase();
  const stems = new Set(words(label).map(stem));
  return terms.some((forms) => forms.some((f) => text.includes(f) || words(f).every((w) => stems.has(stem(w)))));
}
