/**
 * The dev harness's reads of the UI design (harness/checks/ui-design.json), through the page's own events,
 * with no window focused:
 * - `ui.design`: the title bar's buttons, the tabs' shape, gap, corner, width, fonts and lines, their
 *   ellipses, height and close button, each tab's shell icon left of its title (the selected tab's too), its outline and pane bar's color, the
 *   strip's height, and Settings' pane bar and tab rows.
 * - `tab.hover`: View tab on hover: a move onto a tab, off the strip, and the strip scrolled under a still
 *   mouse, with the timings.
 * - `settings.search`: what Settings' search shows for a phrase, and its dividers.
 * - `pane.cursor`: a pane's cursor as its renderer draws it, focused and not, and its blink's timing; with `live`,
 *   as a person sees it, nothing of xterm's set or started again; with `focusDrawn`, the focus as the renderer
 *   draws it (its own redraw), kept through a drawing of another row, and followed by one more drawing where frames
 *   show late (WSLg).
 * - `ui.focusStandIn`: a stand-in for the window's focus, and the focus event a click on the window gives.
 * - `ui.theme`: Settings' Theme as the window shows it: its mode against the app's, every text and
 *   background pair of the palette in use at WCAG AA, the chrome's text on its bar, the panes' scheme and
 *   the content frames' color-scheme; `ui.themeOsSwitch`, the platform's mode switched as the app would
 *   tell it (`platform-chrome`) and back.
 */
import type { Terminal } from '@xterm/xterm';
import { fullText } from '../tab-fit';
import { getSettings, shownBackgroundColor } from '../settings';
import { closeButtonSize, tabHeight } from '../tab-look';
import { paneHeaderMetrics } from '../layout';
import { frameNow, stripHeightNow, systemFrame } from '../frame';
import { SCROLL_SETTLE_MS } from '../tab-hover';
import { STRIP_FADE_PX } from '../tab-strip';
import { blinkEvents } from './blink-trace';
import { lateFramesOn } from '../late-frames';
import { emitTo } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { invoke } from '../invoke';
import { contrast, MIN_TEXT_CONTRAST, parseHex } from '../chrome';
import { TEXT_PAIRS, themeMode } from '../theme';
import { themeNotFollowing, type ThemeReading } from './theme-follows';
import { pause } from '../harness/wait';

const r1 = (n: number) => Math.round(n * 10) / 10;
const frame = () => new Promise((done) => requestAnimationFrame(() => done(undefined)));
const shown = (el: Element | null) => !!el && el.getClientRects().length > 0;
const near = (a: number, b: number, within = 0.6) => Math.abs(a - b) <= within;

/** How long a pane's output must have been still before its blink is read. */
const QUIET_MS = 500;

/** Resolves once `terminal` has parsed no output for QUIET_MS (5 s at most): how long that took. */
function quiet(terminal: Terminal): Promise<number> {
  const start = performance.now();
  return new Promise((done) => {
    let timer = setTimeout(finish, QUIET_MS);
    const cap = setTimeout(finish, 5000);
    const sub = terminal.onWriteParsed(() => {
      clearTimeout(timer);
      timer = setTimeout(finish, QUIET_MS);
    });
    function finish(): void {
      clearTimeout(timer);
      clearTimeout(cap);
      sub.dispose();
      done(performance.now() - start);
    }
  });
}

/** The faint bar's and underline's opacity (vendor/xterm's FAINT_CURSOR_OPACITY, patch 29). */
const FAINT_OPACITY = 0.35;

/**
 * How much later than an 80 ms timer of the page's own, run alongside, the view may change after the last
 * scroll, the view's change itself (timed on the move onto a tab) aside: the poll, and a frame.
 */
const SETTLE_SLACK_MS = 60;

/** A point, in CSS px. */
const PT_PX = 4 / 3;

/**
 * A line of a tab (its title or its shell) as shown against its whole text: whole and fitting, or cut in the
 * middle (`cut`), its start and its end kept, an ellipsis between, fitting; or not laid out (hidden).
 */
function lineFit(line: HTMLElement): { cut: boolean; ok: boolean } {
  if (!shown(line)) return { cut: false, ok: true };
  const whole = fullText(line);
  const text = line.textContent ?? '';
  const fits = line.scrollWidth - line.clientWidth <= 0.5;
  if (text === whole) return { cut: false, ok: fits };
  const at = text.indexOf('…');
  const head = text.slice(0, at);
  const tail = text.slice(at + 1);
  // The ellipsis alone in a line too narrow even for it (a narrow tab, a large font) is all there is to show.
  const least = head.length + tail.length === 0;
  return { cut: true, ok: (fits || least) && at >= 0 && whole.startsWith(head) && whole.endsWith(tail) && head.length + tail.length < whole.length };
}

export function designMetrics() {
  const bar = document.getElementById('titlebar')!.getBoundingClientRect();
  const strip = document.getElementById('titlebar-tabs')!;
  const stripBox = strip.getBoundingClientRect();
  const stripStyle = getComputedStyle(strip);
  const tabs = [...strip.querySelectorAll<HTMLElement>('.titlebar-tab')];
  const first = tabs[0]!;
  const firstBox = first.getBoundingClientRect();
  const cs = getComputedStyle(first);
  const base = parseFloat(cs.fontSize);
  const active = strip.querySelector<HTMLElement>('.titlebar-tab.active');
  const others = tabs.filter((t) => t !== active);
  const lines = tabs.map((tab) => {
    const title = tab.querySelector<HTMLElement>('.tab-title')!;
    const row = tab.querySelector<HTMLElement>('.tab-text')!;
    const icon = tab.querySelector<HTMLImageElement>('.tab-shell-icon');
    // Loaded: a PNG has its size; an SVG of a viewBox alone may have none (WebKit) once loaded.
    const loaded = !!icon && icon.complete && (icon.naturalWidth > 0 || icon.src.startsWith('data:image/svg+xml'));
    const corner = tab.querySelector<HTMLElement>('.tab-corner');
    const glyph = corner?.querySelector<HTMLElement>('.tab-status-activity') ?? null;
    const close = corner?.querySelector<HTMLElement>('.tab-close') ?? null;
    const seen = (el: HTMLElement | null) => !!el && shown(el) && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).opacity !== '0';
    const selected = tab.classList.contains('active');
    const hovered = tab.matches(':hover');
    const activityOn = getSettings().showTabActivity;
    return {
      title: parseFloat(getComputedStyle(title).fontSize),
      titleShown: shown(title),
      // The shell's icon: shown, loaded, the tab's first child, left of the title (when there is one), the close
      // button's size, and centered in the tab as the close button is; its alt the shell's name.
      icon: icon ? { width: r1(icon.getBoundingClientRect().width), loaded, alt: icon.alt } : null,
      iconOk: !!icon && !!close && shown(icon) && loaded && tab.firstElementChild === icon && icon.alt.length > 0
        && (!shown(title) || icon.getBoundingClientRect().right <= title.getBoundingClientRect().left + 0.5)
        && near(icon.getBoundingClientRect().width, close.getBoundingClientRect().width) && near(icon.getBoundingClientRect().height, close.getBoundingClientRect().height)
        && near(icon.getBoundingClientRect().top + icon.getBoundingClientRect().height / 2, close.getBoundingClientRect().top + close.getBoundingClientRect().height / 2),
      // The glyph in the corner, the close button's place and size, the title's line without it: the selected
      // tab shows its close button and no glyph; another its glyph (with Show tab activity) and no close button
      // until hovered.
      glyphCorner: !!corner && !!glyph && !!close && !row.querySelector('.tab-activity')
        && [...row.children].every((c) => c === title || c.classList.contains('tab-status-bell'))
        && near(corner.getBoundingClientRect().width, close.getBoundingClientRect().width) && near(glyph.getBoundingClientRect().left, close.getBoundingClientRect().left)
        && (selected ? seen(close) && !seen(glyph) : hovered ? seen(close) && !seen(glyph) : !seen(close) && seen(glyph) === activityOn),
      cuts: [title].filter((l) => lineFit(l).cut).length,
      fitOk: lineFit(title).ok,
      width: tab.getBoundingClientRect().width,
      height: tab.getBoundingClientRect().height,
      close: tab.querySelector('.tab-close')?.getBoundingClientRect(),
    };
  });
  const header = document.querySelector<HTMLElement>('.tab-content:not([style*="display: none"]) .split-view-leaf-focused > .pane-header');
  const gap = document.getElementById('titlebar-settings-gap')!.getBoundingClientRect();
  const sets = document.getElementById('titlebar-window-sets')!.getBoundingClientRect();
  const gear = document.getElementById('titlebar-settings')!.getBoundingClientRect();
  const buttonWidth = parseFloat(getComputedStyle(document.getElementById('titlebar')!).getPropertyValue('--tp-window-button-width'));
  const slider = document.querySelector<HTMLInputElement>('.settings-panel input[data-setting="paneBarTextSizePt"]');
  const labels = [...document.querySelectorAll<HTMLElement>('.settings-panel [data-search-label]')].map((e) => e.dataset.searchLabel);
  const time = document.querySelector<HTMLInputElement>('.settings-panel input[data-setting="paneShowsTimeModified"]');
  // Both upper corners round (Tab corner round, 6 px by default), the lower ones square.
  const corners = [cs.borderBottomLeftRadius, cs.borderBottomRightRadius];
  // The selected tab's outline (its ::before): top and sides, none at the bottom, its corner, in the focused
  // pane's line (its ::after): the same width, style and color.
  const ring = active ? getComputedStyle(active, '::before') : null;
  const ringWidths = ring ? [ring.borderTopWidth, ring.borderLeftWidth, ring.borderRightWidth, ring.borderBottomWidth].map((w) => parseFloat(w)) : [];
  const outline = ring && active ? {
    widths: ringWidths,
    style: ring.borderTopStyle,
    color: ring.borderTopColor,
    radius: ring.borderTopRightRadius,
    radiusLeft: ring.borderTopLeftRadius,
  } : null;
  const focusedPane = document.querySelector<HTMLElement>('.tab-content:not([style*="display: none"]) .split-view-leaf-focused');
  const paneRing = focusedPane ? getComputedStyle(focusedPane, '::after') : null;
  const paneLine = paneRing ? { width: parseFloat(paneRing.borderTopWidth), style: paneRing.borderTopStyle, color: paneRing.borderTopColor } : null;
  const settings = getSettings();
  const wantTab = tabHeight(settings.tabTitleSizePt, settings.tabPadding);
  // Tab margin: the room above the tabs and left of the first; Tab corner round: their upper corners.
  const margin = settings.tabMargin;
  const radius = `${settings.tabCornerRadius}px`;
  const range = (key: string) => {
    const input = document.querySelector<HTMLInputElement>(`.settings-panel input[data-setting="${key}"]`);
    return input ? [Number(input.min), Number(input.max)] : null;
  };
  // Every other tab's: 1 px solid round the top and sides, open at the bottom, along the corner, in the
  // selected tab's background.
  const ringOf = (tab: HTMLElement) => {
    const r = getComputedStyle(tab, '::before');
    const w = [r.borderTopWidth, r.borderLeftWidth, r.borderRightWidth, r.borderBottomWidth].map((v) => parseFloat(v));
    return { ok: w.slice(0, 3).every((v) => v === 1) && w[3] === 0 && r.borderTopStyle === 'solid' && r.borderTopRightRadius === cs.borderTopRightRadius
      && r.borderTopLeftRadius === cs.borderTopLeftRadius, color: r.borderTopColor };
  };
  const outlineOk = !!outline && !!paneLine && outline.widths.slice(0, 3).every((v) => v === paneLine.width) && outline.widths[3] === 0
    && [ring!.borderLeftStyle, ring!.borderRightStyle, outline.style].every((v) => v === paneLine.style) && ring!.borderBottomStyle === 'none'
    && [ring!.borderLeftColor, ring!.borderRightColor, outline.color].every((v) => v === paneLine.color) && outline.radius === cs.borderTopRightRadius
    && outline.radiusLeft === cs.borderTopLeftRadius;
  const activeBackground = active ? getComputedStyle(active).backgroundColor : '';
  const othersOutlineOk = !!active && others.every((t) => ringOf(t).ok && ringOf(t).color === activeBackground);
  // The close button's room: the tab within its padding.
  const closeRoom = wantTab - 3 - 2 * settings.tabPadding;
  return {
    tabs: tabs.length,
    tabTop: r1(firstBox.top - bar.top),
    // Where the first tab lies in the strip's content (the strip may be scrolled: tabs keep their width).
    tabLeft: r1(firstBox.left + strip.scrollLeft - stripBox.left - parseFloat(stripStyle.borderLeftWidth || '0')),
    tabBottom: r1(bar.bottom - firstBox.bottom),
    tabGapOk: tabs.every((t) => near(t.getBoundingClientRect().top - bar.top, margin)) && near(firstBox.left + strip.scrollLeft - stripBox.left, margin)
      && near(bar.bottom - firstBox.bottom, 0),
    outline,
    outlineOk,
    paneLine,
    othersOutlineOk,
    radius: cs.borderTopRightRadius,
    radiusLeft: cs.borderTopLeftRadius,
    radiusOk: cs.borderTopRightRadius === radius && cs.borderTopLeftRadius === radius && corners.every((c) => c === '0px'),
    fontBase: base,
    fonts: { title: r1(lines[0]!.title) },
    fontsOk: lines.every((l) => settings.tabTitleSizePt === 0 || near(l.title, settings.tabTitleSizePt * PT_PX, 0.1)),
    titleHidden: settings.tabTitleSizePt === 0 ? tabs.every((t) => !shown(t.querySelector('.tab-title'))) : null,
    // No shell line any more: its name is the icon's.
    noShellLine: tabs.every((t) => !t.querySelector('.tab-shell, .tab-shell-row')),
    icon: lines[0]!.icon,
    iconOk: lines.every((l) => l.iconOk),
    tabWidth: r1(lines[0]!.width),
    widthOk: lines.every((l) => near(l.width, settings.tabWidth + 2 * settings.tabPadding)),
    tabHeight: r1(lines[0]!.height),
    tabHeightWanted: wantTab,
    stripHeight: r1(bar.height),
    // The strip as tall as the tabs want, the frame allowing (frame.ts: the system's buttons keep it taller),
    // and the tabs Tab margin below its top, flush with its bottom.
    heightOk: near(bar.height, stripHeightNow()) && bar.height >= wantTab + margin - 0.6
      && (frameNow().mode !== 'termpaper' || near(bar.height, wantTab + margin))
      && lines.every((l) => near(l.height, bar.height - margin)),
    closeOk: lines.every((l) => !l.close || (l.close.height <= closeRoom + 0.5 && near(l.close.height, closeButtonSize(settings.tabTitleSizePt)))),
    ranges: {
      title: range('tabTitleSizePt'), shell: range('tabShellSizePt'), width: range('tabWidth'),
      margin: range('tabMargin'), padding: range('tabPadding'), radius: range('tabCornerRadius'),
    },
    // Every tab's title shown, the selected one's too (it was hidden while the shell line was there).
    titlesShown: settings.tabTitleSizePt === 0 || tabs.every((t) => shown(t.querySelector('.tab-title'))),
    glyphCorner: lines.every((l) => l.glyphCorner),
    strip: stripView(),
    cuts: lines.reduce((n, l) => n + l.cuts, 0),
    fitOk: lines.every((l) => l.fitOk),
    // The lines that do not fit, as laid out: what shows, its whole text, its width against its room.
    unfit: tabs.flatMap((tab, i) => [tab.querySelector<HTMLElement>('.tab-title')!]
      .filter((l) => !lineFit(l).ok)
      .map((l) => ({ tab: i, line: l.className, text: l.textContent, full: fullText(l), scroll: l.scrollWidth, client: l.clientWidth }))).slice(0, 4),
    paneBar: header ? getComputedStyle(header).backgroundColor : null,
    activeTab: active ? getComputedStyle(active).backgroundColor : null,
    paneBarOk: !!header && !!active && getComputedStyle(header).backgroundColor === getComputedStyle(active).backgroundColor,
    buttonWidth,
    buttonGap: r1(gap.width),
    buttonsTogether: near(gear.left - sets.right, 2, 0.6),
    paneBarRange: slider ? [Number(slider.min), Number(slider.max)] : null,
    // The focused pane's bar: its text in Pane bar text size, its height from the text (layout.ts).
    paneBarText: header ? r1(parseFloat(getComputedStyle(header).fontSize)) : null,
    paneBarHeight: header ? r1(header.getBoundingClientRect().height) : null,
    paneBarSizeOk: !!header && near(parseFloat(getComputedStyle(header).fontSize), paneHeaderMetrics(settings.paneBarTextSizePt).fontSize, 0.1)
      && near(header.getBoundingClientRect().height, paneHeaderMetrics(settings.paneBarTextSizePt).height),
    // Show Time Last Modified last in Settings > Panes (settings-order.md), after Remember previous commands.
    timeInPanes: labels.indexOf('Show Time Last Modified') === labels.indexOf('Remember previous commands') + 1,
    timeBoxOff: !!time && !time.checked,
  };
}

/** The tab viewed on hover now, by index (-1: none), and the active tab's. */
function viewState(strip: HTMLElement) {
  const tabs = [...strip.querySelectorAll<HTMLElement>('.titlebar-tab')];
  return { viewed: tabs.findIndex((t) => t.classList.contains('viewed')), active: tabs.findIndex((t) => t.classList.contains('active')) };
}

/** A mouse move at `x, y`, on what is there, as the page hears one. */
function moveAt(x: number, y: number): void {
  (document.elementFromPoint(x, y) ?? document.body).dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: 0 }));
}

/** The cell width a pane's renderer draws with now (CSS px), by xterm's render service. */
function cellWidth(terminal: Terminal): number {
  const dims = (terminal as unknown as { _core: { _renderService: { dimensions: { css: { cell: { width: number } } } } } })._core._renderService.dimensions;
  return dims.css.cell.width;
}

/** A pane's look: its renderer (`webgl` or `dom`) and the font it draws with. */
function look(terminal: Terminal): string {
  const renderer = (terminal as unknown as Internals)._core._renderService._renderer.value;
  const kind = renderer && '_cursorBlinkStateManager' in renderer ? 'webgl' : 'dom';
  const rows = terminal.element?.querySelector<HTMLElement>('.xterm-rows');
  const font = kind === 'dom' && rows ? `${getComputedStyle(rows).fontSize} ${getComputedStyle(rows).fontFamily}` : `${terminal.options.fontSize}px ${terminal.options.fontFamily}`;
  return `${kind} ${font}`;
}

export async function tabHover(params: Record<string, unknown>, terminalsOf: (tab: number) => Terminal[] = () => []) {
  const strip = document.getElementById('titlebar-tabs')!;
  const tabs = [...strip.querySelectorAll<HTMLElement>('.titlebar-tab')];
  const before = viewState(strip);
  const index = typeof params.tab === 'number' ? params.tab : before.active === 0 ? 1 : 0;
  const target = tabs[index];
  if (!target) throw new Error(`no tab ${index}`);
  // The strip at its start (the selected tab may have scrolled it): a scroll the hover takes for a browse,
  // so the move onto the tab waits until that has settled; as it does after a scroll just before (a reading
  // before this one put the strip back at its start as it ended).
  strip.scrollLeft = 0;
  await pause(SCROLL_SETTLE_MS + 60);
  await frame();
  const box = target.getBoundingClientRect();
  // The view's change itself, timed (its panes laid out and drawn): the scroll's settle is held to it too.
  const switchStart = performance.now();
  moveAt(box.left + box.width / 2, box.top + box.height / 2);
  // At once: nothing waited for.
  const now = viewState(strip);
  // Then unseen until its panes have drawn: how long, and the cell width they draw with as it shows, against
  // the selected tab's (a pane's first frame drew with its old metrics, its letters spaced out).
  const viewedContent = document.querySelector<HTMLElement>('.tab-content.tab-content-viewed');
  const heldAtFirst = viewedContent?.style.visibility === 'hidden';
  while (viewedContent && viewedContent.style.visibility === 'hidden' && performance.now() - switchStart < 1000) await pause(1);
  const holdMs = performance.now() - switchStart;
  const shownCells = terminalsOf(index).map(cellWidth);
  const selectedCells = terminalsOf(before.active).map(cellWidth);
  const viewedBox = document.querySelector('.tab-content.tab-content-viewed')?.getBoundingClientRect();
  const activeBox = [...document.querySelectorAll<HTMLElement>('.tab-content:not(.tab-content-viewed)')].find((c) => c.style.display !== 'none')?.getBoundingClientRect();
  const covers = !!viewedBox && !!activeBox && near(viewedBox.left, activeBox.left) && near(viewedBox.top, activeBox.top)
    && near(viewedBox.width, activeBox.width) && near(viewedBox.height, activeBox.height);
  const firstLook = terminalsOf(index).map(look);
  // The selected tab's view under the one shown: unseen, none of its panes' text showing through the view
  // (a webpage background, a pane less than opaque). Its computed opacity, and each of its panes' screens
  // seen at all (opacity along the way up, visibility).
  const selectedContent = [...document.querySelectorAll<HTMLElement>('.tab-content:not(.tab-content-viewed)')].find((c) => c.style.display !== 'none');
  const seenAt = (el: Element | null): boolean => {
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const st = getComputedStyle(e);
      if (st.opacity === '0' || st.visibility === 'hidden' || st.display === 'none') return false;
    }
    return !!el;
  };
  const selectedScreens = [...(selectedContent?.querySelectorAll('.xterm-screen') ?? [])];
  const selectedSeen = selectedScreens.filter(seenAt).length;
  // Through the frame that draws it.
  await frame();
  const switchMs = performance.now() - switchStart;
  // `look`: the hovered panes' renderer and font as the view first shows and 300 ms later, the mouse still
  // on the tab: one look a hover (the Mac's change of renderer showed as the font changing).
  let lookLater: string[] | null = null;
  if (params.look === true) {
    await pause(300);
    lookLater = terminalsOf(index).map(look);
  }
  strip.dispatchEvent(new MouseEvent('mouseleave'));
  const after = viewState(strip);
  const result: Record<string, unknown> = {
    cells: { shown: shownCells.map(r1), selected: selectedCells.map(r1) },
    cellsOk: shownCells.length > 0 && selectedCells.length > 0 && shownCells.every((w) => w > 0 && near(w, selectedCells[0]!, 0.01)),
    held: heldAtFirst,
    holdMs: Math.round(holdMs),
    holdOk: heldAtFirst && holdMs <= 150,
    immediate: now.viewed === index && now.active === before.active,
    covers,
    back: after.viewed === -1 && after.active === before.active,
    // While the view showed: the selected tab's panes, and how many of them could be seen; after, seen again.
    selected: { panes: selectedScreens.length, seen: selectedSeen, seenAfter: selectedScreens.filter(seenAt).length },
    selectedUnseen: selectedScreens.length > 0 && selectedSeen === 0 && selectedScreens.every(seenAt),
  };
  if (lookLater) {
    result.look = { first: firstLook, later: lookLater };
    result.lookSame = firstLook.length > 0 && firstLook.every((l, i) => l === lookLater![i]);
  }
  // The strip scrolled under a still mouse (a Shift+wheel's steps, 16 ms apart).
  const scrolls = strip.scrollWidth > strip.clientWidth + 1;
  result.scrolls = scrolls;
  if (scrolls) {
    const at = { x: strip.getBoundingClientRect().left + Math.min(strip.clientWidth / 2, 200), y: box.top + box.height / 2 };
    moveAt(at.x, at.y);
    const start = viewState(strip).viewed;
    let lastScroll = 0;
    const onScroll = () => { lastScroll = performance.now(); };
    strip.addEventListener('scroll', onScroll);
    // A change of view counts as during the scroll only when it came sooner than SCROLL_SETTLE_MS after a
    // scroll: on a loaded machine a 16 ms step can come later than that, and the view then rightly changes.
    let early = 0;
    let was = start;
    const gaps: number[] = [];
    let previous = performance.now();
    try {
      const steps = typeof params.steps === 'number' ? params.steps : 10;
      // `wheel`: each step a wheel over the tab under the mouse, as the page hears one (strip-wheel.ts
      // scrolls the strip): "x" deltaX alone (macOS's Shift+wheel, a trackpad's swipe), "shiftY" deltaY with
      // Shift (Windows' and Linux's). Else the strip's scroll set, as the engine's own scrolling sets it.
      const wheel = params.wheel === 'x' ? { deltaX: 40, deltaY: 0 } : params.wheel === 'shiftY' ? { deltaX: 0, deltaY: 40, shiftKey: true } : null;
      let wheelMoves = 0;
      for (let i = 0; i < steps; i++) {
        if (wheel) {
          const left = strip.scrollLeft;
          (document.elementFromPoint(at.x, at.y) ?? strip).dispatchEvent(new WheelEvent('wheel', { ...wheel, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true }));
          if (strip.scrollLeft > left) wheelMoves++;
        } else strip.scrollLeft += 40;
        await pause(16);
        const now = viewState(strip).viewed;
        if (now !== was && performance.now() - lastScroll < SCROLL_SETTLE_MS - 2) early++;
        was = now;
        gaps.push(Math.round(performance.now() - previous));
        previous = performance.now();
      }
      // The page's own timer lateness now, for the same wait: the view's change is held to it.
      const control = performance.now();
      let late = SCROLL_SETTLE_MS;
      setTimeout(() => { late = performance.now() - control; }, SCROLL_SETTLE_MS);
      const under = document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>('.titlebar-tab');
      const expected = under ? tabs.indexOf(under) : -1;
      const want = expected === viewState(strip).active ? -1 : expected;
      const t0 = performance.now();
      while (viewState(strip).viewed !== want && performance.now() - t0 < 1000) await pause(2);
      const settle = performance.now() - lastScroll;
      await pause(Math.max(0, SCROLL_SETTLE_MS + 20 - (performance.now() - control)));
      result.duringScroll = early;
      result.stepGaps = gaps;
      result.settleMs = Math.round(settle);
      result.timerMs = Math.round(late);
      result.switchMs = Math.round(switchMs);
      result.settledOn = viewState(strip).viewed === want;
      if (wheel) {
        result.wheel = params.wheel;
        result.wheelOk = wheelMoves === steps;
      }
      result.settleOk = early === 0 && result.settledOn === true && settle >= SCROLL_SETTLE_MS - 2
        && settle - switchMs <= Math.max(late, SCROLL_SETTLE_MS) + SETTLE_SLACK_MS;
    } finally {
      strip.removeEventListener('scroll', onScroll);
      strip.dispatchEvent(new MouseEvent('mouseleave'));
      strip.scrollLeft = 0;
    }
  }
  return result;
}

export function settingsSearch(params: Record<string, unknown>) {
  const panel = document.querySelector<HTMLElement>('.settings-panel')!;
  const input = panel.querySelector<HTMLInputElement>('.settings-search')!;
  input.value = typeof params.phrase === 'string' ? params.phrase : '';
  input.dispatchEvent(new Event('input'));
  const body = panel.querySelector<HTMLElement>('.settings-body')!;
  const items = [...body.querySelectorAll<HTMLElement>('[data-search-label], .settings-separator')].filter(shown);
  const found = items.filter((e) => !e.classList.contains('settings-separator')).map((e) => e.dataset.searchLabel);
  const seps = items.map((e) => e.classList.contains('settings-separator'));
  // A divider only between two settings shown, never two together, none at either end.
  const dividersOk = seps.every((sep, i) => !sep || (i > 0 && i < seps.length - 1 && !seps[i - 1] && !seps[i + 1]));
  const empty = shown(panel.querySelector('.settings-search-empty'));
  if (params.clear === true) {
    input.value = '';
    input.dispatchEvent(new Event('input'));
  }
  return { phrase: params.phrase, found, dividers: seps.filter(Boolean).length, dividersOk, empty };
}

/**
 * A settings panel's table of contents (settings-toc.ts) used as the user does, through the page's own events:
 * Settings' (`panel` "settings") or the open Pane Settings' ("pane"). Each entry shown pressed: its section's
 * heading at the scroll view's top (`reached`: within 2 px, or the view at its end where the section is too
 * near it), the entry marked current, and nothing but the view scrolled (`viewOnly`: the window and the box
 * the panel lies in unscrolled). Then the keyboard: the first entry focused, Down to the second (`downMoves`:
 * it has the keyboard and is marked), Enter on it gives the keyboard to its section (`enterEnters`). The
 * names in order (`names`), each two words at most (`shortNames`), every setting's row once (`keysOnce`), and
 * the panel's and the column's widths.
 */
export async function settingsToc(params: Record<string, unknown>) {
  const pane = params.panel === 'pane';
  const panel = document.querySelector<HTMLElement>(pane ? '.pane-config:not(.pane-config-closing)' : '.settings-panel');
  if (!panel) throw new Error(pane ? 'no Pane Settings open' : 'no Settings panel');
  const view = panel.querySelector<HTMLElement>(pane ? '.pane-config-body' : '.settings-body')!;
  const toc = panel.querySelector<HTMLElement>(pane ? '.pane-config-toc' : '.settings-toc')!;
  const entries = [...toc.querySelectorAll<HTMLButtonElement>('.settings-toc-item')].filter((e) => !e.hidden);
  const names = entries.map((e) => e.textContent ?? '');
  const holder = panel.parentElement!;
  const scrolled0 = [window.scrollX, window.scrollY, holder.scrollLeft, holder.scrollTop, panel.scrollTop].join(',');
  const pad = parseFloat(getComputedStyle(view).paddingTop) || 0;
  const missed: string[] = [];
  const unmarked: string[] = [];
  for (const entry of entries) {
    entry.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    await frame();
    const id = entry.dataset.section!;
    const heading = view.querySelector<HTMLElement>(`[data-section="${id}"] > .settings-group-heading, [data-section="${id}"] > .pane-config-section`);
    const offset = heading ? heading.getBoundingClientRect().top - view.getBoundingClientRect().top - pad : NaN;
    const atEnd = view.scrollTop >= view.scrollHeight - view.clientHeight - 1;
    if (!(Math.abs(offset) <= 2 || (atEnd && offset > 0 && offset < view.clientHeight))) missed.push(`${id}@${Math.round(offset)}`);
    if (!entry.classList.contains('settings-toc-current')) unmarked.push(id);
  }
  const viewOnly = [window.scrollX, window.scrollY, holder.scrollLeft, holder.scrollTop, panel.scrollTop].join(',') === scrolled0;
  // The keyboard: Down from the first, then Enter (a click with no pointer).
  let downMoves = false;
  let enterEnters = false;
  const was = document.activeElement as HTMLElement | null;
  if (entries.length > 1) {
    entries[0]!.focus({ preventScroll: true });
    entries[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await frame();
    downMoves = document.activeElement === entries[1] && entries[1]!.classList.contains('settings-toc-current');
    entries[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
    await frame();
    const section = view.querySelector(`[data-section="${entries[1]!.dataset.section}"]`);
    enterEnters = !!section && section.contains(document.activeElement);
  }
  // Back to the top, the keyboard where it was.
  entries[0]?.click();
  was?.focus({ preventScroll: true });
  const keys = [...view.querySelectorAll<HTMLElement>('[data-key]')].map((e) => e.dataset.key);
  return {
    current: toc.querySelector<HTMLElement>('.settings-toc-current')?.dataset.section ?? null,
    downMoves,
    enterEnters,
    keysOnce: keys.length > 0 && new Set(keys).size === keys.length,
    missed,
    names,
    panelWidth: Math.round(panel.getBoundingClientRect().width),
    reachedAll: missed.length === 0 && entries.length > 0,
    shortNames: names.every((n) => n.trim().split(/\s+/).length <= 2),
    tocWidth: Math.round(toc.getBoundingClientRect().width),
    unmarked,
    viewOnly,
  };
}

/** What the bridge reads of xterm's renderer (internals, for this check alone). */
interface Internals {
  _core: { _renderService: { _renderer: { value: Record<string, unknown> & { _coreBrowserService?: object } } } };
}

/** The renderer's cursor model's style (null: none), and how many rectangles it draws. */
function drawnCursor(renderer: Record<string, unknown>) {
  const model = renderer._model as { cursor?: { style: string } } | undefined;
  const rects = (renderer._rectangleRenderer as { value?: { _verticesCursor: { count: number } } } | undefined)?.value?._verticesCursor.count;
  return { style: model?.cursor?.style ?? null, rects: rects ?? null };
}

/**
 * The blink as its timer shows and hides the cursor, read once the pane's output is quiet (a shell's prompt
 * drawn after a start moves the cursor, and xterm starts its blink again at a move): each change's time from
 * the last. A move of the cursor or output meanwhile starts the blink again: the stretch it cuts is no
 * blink's, and left out.
 */
async function readBlink(terminal: Terminal, renderer: Record<string, unknown>, params: Record<string, unknown>, restart: (() => void) | null) {
  const o = terminal.options;
  const blink = () => (renderer._cursorBlinkStateManager as { value?: { isCursorVisible: boolean } }).value;
  const changes: number[] = [];
  const restarts: number[] = [];
  // From the wait for quiet output on (its times negative): the reading's own start is the stand-in's.
  let t0 = performance.now();
  // The reading stands in for the focus for its length: the desktop taking the window's focus meanwhile and
  // giving it back (WSLg trades it with the harness's window every few hundred ms in a hand check) neither
  // pauses the blink's timer nor starts it again. The renderer's own focus and blur are held off until the
  // reading ends; each blur is still told (blinkAway). A timer that was not running stays so: nothing here
  // starts it, but `restart`, the stand-in reading's own start of it (none for the live reading).
  const away: string[] = [];
  const ms = typeof params.ms === 'number' ? params.ms : 2300;
  let started = false;
  const onBlur = (e: Event) => {
    away.push(`blur ${e.target === window ? 'window' : (e.target as Element).tagName?.toLowerCase() ?? '?'} ${started ? Math.round(performance.now() - t0) : 'before'}`);
  };
  const onVisibility = () => away.push(`${document.visibilityState} ${Math.round(performance.now() - t0)}`);
  const held = ['handleBlur', 'handleFocus'].map((name) => {
    const own = Object.prototype.hasOwnProperty.call(renderer, name);
    const was = renderer[name];
    renderer[name] = () => {};
    return () => {
      if (own) renderer[name] = was;
      else delete renderer[name];
    };
  });
  window.addEventListener('blur', onBlur, true);
  document.addEventListener('visibilitychange', onVisibility);
  // `blurInWait`: the window's blur 100 ms into the wait for quiet output, as the desktop gives one.
  const timers: ReturnType<typeof setTimeout>[] = [];
  if (params.blurInWait === true) timers.push(setTimeout(() => window.dispatchEvent(new FocusEvent('blur')), 100));
  // `tugMs`: the window's blur and focus by turns that often, from the wait on, as WSLg trades the focus.
  let tug: ReturnType<typeof setInterval> | null = null;
  if (typeof params.tugMs === 'number' && params.tugMs > 0) {
    let blurred = false;
    tug = setInterval(() => {
      blurred = !blurred;
      window.dispatchEvent(new FocusEvent(blurred ? 'blur' : 'focus'));
    }, params.tugMs);
  }
  let blinkQuietMs = 0;
  let moved: { dispose(): void }[] = [];
  try {
    restart?.();
    blinkQuietMs = Math.round(await quiet(terminal));
    t0 = performance.now();
    started = true;
    const end = t0 + ms;
    moved = [terminal.onCursorMove(() => restarts.push(performance.now() - t0)), terminal.onWriteParsed(() => restarts.push(performance.now() - t0))];
    // `blurAt`: the window's blur that many ms into the reading, as the desktop gives one.
    if (typeof params.blurAt === 'number') timers.push(setTimeout(() => window.dispatchEvent(new FocusEvent('blur')), params.blurAt));
    let was = blink()?.isCursorVisible ?? true;
    while (performance.now() < end) {
      await pause(4);
      const now = blink()?.isCursorVisible ?? true;
      if (now !== was) changes.push(performance.now() - t0);
      was = now;
    }
  } finally {
    for (const d of moved) d.dispose();
    for (const t of timers) clearTimeout(t);
    if (tug !== null) clearInterval(tug);
    window.removeEventListener('blur', onBlur, true);
    document.removeEventListener('visibilitychange', onVisibility);
    for (const put of held) put();
  }
  // From one change to the next (the first, from the timer's start before the reading, is left out), but
  // not a stretch a restart fell in.
  const blinks = changes.slice(1).map((t, i) => ({ from: changes[i]!, to: t }))
    .filter((g) => !restarts.some((r) => r >= g.from - 4 && r <= g.to))
    .map((g) => Math.round(g.to - g.from));
  const interval = o.cursorBlinkInterval ?? 600;
  const blinkOk = o.cursorBlink ? blinks.length >= 3 && blinks.every((g) => Math.abs(g - interval) <= 60) : changes.length === 0;
  return { blinkAway: away, blinkOk, blinkQuietMs, blinkRestarts: restarts.length, blinks, ...(blinkOk ? {} : { blinkTimers: blinkEvents(12) }) };
}

/**
 * `ui.focusStandIn`: the page's stand-in for its window's focus, which no window has where the harness runs
 * unfocused. On: document.hasFocus is true, and the window hears the focus event a person's click on it
 * gives (with no focus event for the element the page had focused before, as WebView2 and WebKitGTK give
 * none). Off: the window's blur, and document.hasFocus its own again.
 */
export function focusStandIn(params: Record<string, unknown>) {
  if (params.on === false) {
    window.removeEventListener('blur', desktopBlur, true);
    standInBlurs = 0;
    window.dispatchEvent(new FocusEvent('blur'));
    delete (document as { hasFocus?: unknown }).hasFocus;
  } else {
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true });
    // While it stands in, the desktop's own blurs (the window's and its elements', as WSLg trades the focus
    // with the harness's window in a hand check) reach none of the page: the stand-in has the focus.
    window.addEventListener('blur', desktopBlur, true);
    window.dispatchEvent(new FocusEvent('focus'));
  }
  return { hasFocus: document.hasFocus(), desktopBlurs: standInBlurs };
}

/** The desktop's blurs held off by the stand-in, since it went on. */
let standInBlurs = 0;

/** A blur the desktop gave (trusted), while the stand-in is on: stopped before anything in the page has it. */
function desktopBlur(e: Event): void {
  if (!e.isTrusted) return;
  standInBlurs++;
  e.stopImmediatePropagation();
}

/**
 * `pane.cursor` with `live`: the pane's cursor as a person sees it, nothing of xterm's set or started again.
 * The pane has the keyboard as a click gives it (its textarea focused, where it is not already), the window's
 * focus is `ui.focusStandIn`'s, and the blink is read from the renderer's own timer: `paused` where it has
 * none running, `timers` its last events (blink-trace.ts).
 */
async function liveCursor(terminal: Terminal, renderer: Record<string, unknown>, params: Record<string, unknown>) {
  const o = terminal.options;
  if (document.activeElement !== terminal.textarea) terminal.focus();
  await frame();
  await frame();
  const manager = (renderer._cursorBlinkStateManager as { value?: { isPaused: boolean } }).value;
  const browser = renderer._coreBrowserService as { isFocused: boolean };
  const model = renderer._model as { cursor?: { style: string } } | undefined;
  return {
    live: { focused: browser.isFocused, paused: manager ? manager.isPaused : null, style: model?.cursor?.style ?? null },
    options: { style: o.cursorStyle, blink: o.cursorBlink, interval: o.cursorBlinkInterval, inactive: o.cursorInactiveStyle },
    // Nothing of the timer started again: its state is the app's.
    ...(await readBlink(terminal, renderer, params, null)),
    timers: blinkEvents(12),
  };
}

export async function paneCursor(terminal: Terminal, params: Record<string, unknown>) {
  const o = terminal.options;
  const renderer = (terminal as unknown as Internals)._core._renderService._renderer.value;
  if (params.live === true) {
    if (!('_cursorBlinkStateManager' in renderer)) return { kind: 'dom' };
    return { kind: 'webgl', ...(await liveCursor(terminal, renderer, params)) };
  }
  const kind = '_cursorBlinkStateManager' in renderer ? 'webgl' : 'dom';
  const redraw = async () => {
    terminal.refresh(0, terminal.rows - 1);
    await frame();
    await frame();
  };
  // xterm draws no cursor until the terminal's first focus or key (its _showCursor), which no pane has had
  // where no window has the focus: marked shown, as that first focus would.
  const core = (terminal as unknown as { _core: { coreService: { isCursorInitialized: boolean } } })._core;
  const initialized = core.coreService.isCursorInitialized;
  core.coreService.isCursorInitialized = true;
  await redraw();
  const state = (terminal as unknown as { _core: { coreService: { isCursorInitialized: boolean; isCursorHidden: boolean }; _renderService: { _isPaused: boolean; _isHeld?: boolean } } })._core;
  const result: Record<string, unknown> = {
    kind,
    cursorState: { initialized, hidden: state.coreService.isCursorHidden, paused: state._renderService._isPaused, y: terminal.buffer.active.cursorY },
    options: { style: o.cursorStyle, blink: o.cursorBlink, interval: o.cursorBlinkInterval, inactive: o.cursorInactiveStyle },
  };
  if (kind !== 'webgl') return result;
  if (params.focusDrawn === true) return { ...result, focusDrawn: await focusDrawn(terminal, renderer, redraw) };
  const rect = (renderer._rectangleRenderer as { value?: { _cursorFloat: Float32Array; _cursorFaintFloat?: Float32Array } }).value;
  if (rect?._cursorFaintFloat) result.faintAlpha = r1((rect._cursorFaintFloat[3]! / rect._cursorFloat[3]!) * 100) / 100;
  result.faintOk = result.faintAlpha === FAINT_OPACITY;
  // The pane drawn as without the focus, then as with it, whatever the window has (its renderer told so; a
  // blink started anew, so its cursor is shown as it is read).
  const browser = renderer._coreBrowserService!;
  const focus = (on: boolean) => Object.defineProperty(browser, 'isFocused', { configurable: true, get: () => on });
  try {
    focus(false);
    (renderer._updateCursorBlink as () => void).call(renderer);
    await redraw();
    result.unfocused = drawnCursor(renderer);
    focus(true);
    (renderer._updateCursorBlink as () => void).call(renderer);
    await redraw();
    result.focused = drawnCursor(renderer);
    // The stand-in's own start of the blink, once more as the reading begins (a blur since may have paused it).
    if (params.blink === true) Object.assign(result, await readBlink(terminal, renderer, params, () => (renderer._updateCursorBlink as () => void).call(renderer)));
  } finally {
    delete (browser as { isFocused?: boolean }).isFocused;
    (renderer._updateCursorBlink as () => void).call(renderer);
    await redraw();
  }
  return result;
}

/**
 * `pane.cursor` with `focusDrawn`: the pane given the focus as a click gives it, its renderer told (its own
 * redraw, "redraw only", which xterm's public onRender does not tell), the window's focus stood in for. Then:
 * - `focused`, the cursor drawn;
 * - `otherRow`, the cursor drawn after a drawing of one row that is not the cursor's (WSLg's follow-up draws row 0):
 *   upstream's WebGL renderer drew none then (vendor/xterm PATCHES.md 37);
 * - `followed`, where frames show late (late-frames.ts), whether the focus's drawing was followed by one more,
 *   which brings it to the screen; null elsewhere. Unfollowed, a click showed the drawing before it: under WSLg
 *   the focused cursor showed only at a second click.
 */
async function focusDrawn(terminal: Terminal, renderer: Record<string, unknown>, redraw: () => Promise<void>) {
  const browser = renderer._coreBrowserService!;
  const refreshed: [number, number][] = [];
  const own = terminal as unknown as { refresh(start: number, end: number): void };
  const refresh = own.refresh;
  own.refresh = (start, end) => {
    refreshed.push([start, end]);
    refresh.call(terminal, start, end);
  };
  try {
    Object.defineProperty(browser, 'isFocused', { configurable: true, get: () => true });
    (renderer.handleFocus as () => void).call(renderer);
    for (let i = 0; i < 4; i++) await frame();
    const focused = drawnCursor(renderer);
    const followed = lateFramesOn() ? refreshed.some(([s, e]) => s === 0 && e === 0) : null;
    const other = terminal.buffer.active.cursorY === 0 ? terminal.rows - 1 : 0;
    refresh.call(terminal, other, other);
    await frame();
    await frame();
    return { focused, followed, otherRow: drawnCursor(renderer) };
  } finally {
    delete (own as { refresh?: unknown }).refresh;
    delete (browser as { isFocused?: boolean }).isFocused;
    (renderer._updateCursorBlink as () => void).call(renderer);
    await redraw();
  }
}

/**
 * `ui.fieldMenu`: a Termpaper text field's menu, as the user uses it, through the page's own events: the field
 * (`selector`) given `text` and all of it selected, a right click on it, then the menu's `item` pressed (its
 * press, then its click), or with `escape` an Esc instead. What came of it: whether the menu showed, whether
 * Settings and Pane Settings are still open, the field's text after, and whether it is still in the page.
 */
export async function fieldMenu(root: ParentNode, params: Record<string, unknown>) {
  const selector = typeof params.selector === 'string' ? params.selector : '';
  const field = root.querySelector<HTMLInputElement>(selector);
  if (!field) throw new Error(`nothing matches ${selector}`);
  const settingsWas = !!document.querySelector('.settings-panel-open');
  const paneWas = !!document.querySelector('.pane-config');
  if (typeof params.text === 'string') {
    field.focus({ preventScroll: true });
    field.value = params.text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
  // `selection` [start, end]: the field's selection (a caret where they are the same) before the right click,
  // else all of its text. The press first, as the user's; with `engineSelects`, all of the text selected
  // between press and menu, as WebKit on the Mac selects the word under a right click: the menu keeps the
  // selection as it was before the press (`selectionKept`).
  const sel = Array.isArray(params.selection) ? (params.selection as number[]) : [0, field.value.length];
  field.setSelectionRange(sel[0]!, sel[1]!);
  const r = field.getBoundingClientRect();
  const x = r.left + Math.min(20, r.width / 2);
  const y = r.top + r.height / 2;
  const press = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2, buttons: 2 };
  field.dispatchEvent(new MouseEvent('mousedown', press));
  if (params.engineSelects === true) field.setSelectionRange(0, field.value.length);
  field.dispatchEvent(new MouseEvent('contextmenu', press));
  const menu = document.querySelector<HTMLElement>('.termpaper-field-menu');
  const shown = !!menu && menu.style.display === 'block';
  const selectionAfter = [field.selectionStart, field.selectionEnd];
  const selectionKept = selectionAfter[0] === sel[0] && selectionAfter[1] === sel[1];
  if (params.escape === true) {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  } else {
    const label = typeof params.item === 'string' ? params.item : '';
    const item = [...(menu?.querySelectorAll<HTMLElement>('.split-menu-item') ?? [])].find((i) => i.textContent === label);
    if (!item) throw new Error(`the field's menu has no ${label}`);
    const at = item.getBoundingClientRect();
    const init = { bubbles: true, cancelable: true, clientX: at.left + 4, clientY: at.top + 4, button: 0 };
    item.dispatchEvent(new MouseEvent('mousedown', { ...init, buttons: 1 }));
    item.dispatchEvent(new MouseEvent('mouseup', init));
    item.click();
  }
  await pause(100);
  return {
    fieldThere: field.isConnected,
    menuGone: !menu || menu.style.display !== 'block',
    paneSettingsOpen: paneWas ? !!document.querySelector('.pane-config:not(.pane-config-closing)') : null,
    selectionAfter,
    selectionKept,
    settingsOpen: settingsWas ? !!document.querySelector('.settings-panel-open') : null,
    shown,
    value: field.value,
  };
}

/**
 * `pane.settingsClose`: the open Pane Settings closed by `how` (`escape`, `close`: its ×, `outside`: a press on
 * the pane's text), as the page hears it: how long it took to go (`ms`), whether it slid out to the right
 * (`slid`), and its transition's duration and easing against the Settings panel's (`same`).
 */
export async function paneSettingsClose(params: Record<string, unknown>) {
  const panel = document.querySelector<HTMLElement>('.pane-config:not(.pane-config-closing)');
  if (!panel) throw new Error('no Pane Settings open');
  const how = typeof params.how === 'string' ? params.how : 'escape';
  // Read now: a computed style is live, and empty once its element has gone.
  const ownStyle = getComputedStyle(panel);
  const own = { transitionDuration: ownStyle.transitionDuration, transitionTimingFunction: ownStyle.transitionTimingFunction };
  const settingsStyle = getComputedStyle(document.querySelector<HTMLElement>('.settings-panel')!);
  const settings = { transitionDuration: settingsStyle.transitionDuration, transitionTimingFunction: settingsStyle.transitionTimingFunction };
  const left0 = panel.getBoundingClientRect().left;
  let maxLeft = left0;
  const start = performance.now();
  if (how === 'close') panel.querySelector<HTMLElement>('.pane-config-close')!.click();
  else if (how === 'outside') {
    const pane = panel.parentElement!.querySelector<HTMLElement>('.xterm-screen') ?? panel.parentElement!;
    const r = pane.getBoundingClientRect();
    pane.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10, button: 0, buttons: 1 }));
  } else panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  while (panel.isConnected && performance.now() - start < 2000) {
    await frame();
    if (panel.isConnected) maxLeft = Math.max(maxLeft, panel.getBoundingClientRect().left);
  }
  const ms = performance.now() - start;
  return {
    duration: own.transitionDuration,
    easing: own.transitionTimingFunction,
    gone: !panel.isConnected,
    ms: Math.round(ms),
    same: own.transitionDuration === settings.transitionDuration && own.transitionTimingFunction === settings.transitionTimingFunction,
    slid: maxLeft > left0 + 20,
  };
}

/**
 * The strip as it scrolls: whether its tabs overflow it (`scrolls`), the selected tab whole within it
 * (`activeVisible`), and the edges marked where tabs are out of view (`moreLeft`, `moreRight`, as the scroll
 * has them: `edgesOk`).
 */
export function stripView() {
  const strip = document.getElementById('titlebar-tabs')!;
  const s = strip.getBoundingClientRect();
  const active = strip.querySelector<HTMLElement>('.titlebar-tab.active');
  const a = active?.getBoundingClientRect();
  const left = strip.scrollLeft > 0.5;
  const right = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 0.5;
  const moreLeft = strip.classList.contains('tp-more-left');
  const moreRight = strip.classList.contains('tp-more-right');
  const mask = getComputedStyle(strip).getPropertyValue('mask-image') || getComputedStyle(strip).getPropertyValue('-webkit-mask-image');
  // Clear of the fade on a side with more tabs beyond it.
  const all = [...strip.querySelectorAll('.titlebar-tab')];
  const i = active ? all.indexOf(active) : -1;
  const fade = STRIP_FADE_PX;
  return {
    activeClear: !!a && (i === 0 || a.left >= s.left + fade - 0.5) && (i === all.length - 1 || a.right <= s.right - fade + 0.5),
    activeVisible: !!a && a.left >= s.left - 0.5 && a.right <= s.right + 0.5,
    edgesOk: moreLeft === left && moreRight === right && ((left || right) === /linear-gradient/.test(mask)),
    moreLeft,
    moreRight,
    scrolls: strip.scrollWidth > strip.clientWidth + 1,
  };
}

/**
 * `tab.drag`: tab `from` dragged along the strip as the page hears a mouse do it (a press on it, moves, and a
 * release), to the strip's right end and held there while it scrolls, then let go: whether the strip scrolled
 * to its end under the dragged tab (`scrolled`), where the tab went (`to`, `last`), and whether the strip shows
 * the moved tab whole after the drop (`movedVisible`), the selected tab staying selected (`selectedKept`).
 */
export async function tabDrag(params: Record<string, unknown>) {
  const strip = document.getElementById('titlebar-tabs')!;
  const tabs = () => [...strip.querySelectorAll<HTMLElement>('.titlebar-tab')];
  const from = typeof params.from === 'number' ? params.from : 0;
  const tab = tabs()[from];
  if (!tab) throw new Error(`no tab ${from}`);
  const id = tab.dataset.tabId;
  const selected = strip.querySelector<HTMLElement>('.titlebar-tab.active')?.dataset.tabId;
  const s = strip.getBoundingClientRect();
  const y = s.top + s.height / 2;
  const t = tab.getBoundingClientRect();
  const x0 = Math.max(s.left + 4, Math.min(t.left + 20, s.right - 4));
  const ev = (type: string, x: number, buttons: number) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons });
  tab.dispatchEvent(ev('mousedown', x0, 1));
  const edge = s.right - 3;
  for (const x of [x0 + 20, (x0 + edge) / 2, edge]) {
    document.dispatchEvent(ev('mousemove', x, 1));
    await pause(30);
  }
  const t0 = performance.now();
  while (strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1 && performance.now() - t0 < 5000) await pause(20);
  const scrolled = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1;
  document.dispatchEvent(ev('mouseup', edge, 0));
  await pause(100);
  const order = tabs();
  const moved = order.find((e) => e.dataset.tabId === id);
  const m = moved?.getBoundingClientRect();
  const s2 = strip.getBoundingClientRect();
  return {
    last: !!moved && order.indexOf(moved) === order.length - 1,
    movedVisible: !!m && m.left >= s2.left - 0.5 && m.right <= s2.right + 0.5,
    scrolled,
    selectedKept: strip.querySelector<HTMLElement>('.titlebar-tab.active')?.dataset.tabId === selected,
    to: moved ? order.indexOf(moved) : -1,
  };
}

/** `rgb(r, g, b)` or `#rrggbb` (a computed color or a token's value) as `#rrggbb`, or null. */
function hexOf(value: string): string | null {
  const v = value.trim();
  if (parseHex(v)) return v.toLowerCase();
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(v);
  if (!m || (m[4] !== undefined && Number(m[4]) < 1)) return null;
  return `#${[m[1], m[2], m[3]].map((c) => Number(c).toString(16).padStart(2, '0')).join('')}`;
}

/** The focused pane's background, as drawn (the leaf's), `#rrggbb`. */
function paneBackground(): string | null {
  const leaf = document.querySelector<HTMLElement>('.tab-content:not([style*="display: none"]) .split-view-leaf');
  return leaf ? hexOf(getComputedStyle(leaf).backgroundColor) : null;
}

/** The mode the app says now and the platform's chrome color for it (window_platform's `chrome`). */
async function appChrome(): Promise<{ theme: string | null; active: string | null }> {
  const platform = await invoke<{ chrome?: { theme?: string; active?: string | null } }>('window_platform');
  return { theme: platform.chrome?.theme ?? null, active: platform.chrome?.active ?? null };
}

/** The chrome and background as last read in each mode (`ui.theme`), to set each against the other. */
const readIn: Partial<Record<string, ThemeReading>> = {};

/** The strip's bar, a window button's icon and the window's background as drawn now (`ThemeReading`). */
function themeReading(root: HTMLElement, platform: string | null): ThemeReading {
  const strip = document.getElementById('titlebar');
  const drawn = strip ? hexOf(getComputedStyle(strip).backgroundColor) : null;
  const button = document.querySelector<HTMLElement>('.titlebar-btn') ?? document.getElementById('titlebar-settings');
  const back = document.getElementById('termpaper-root');
  const set = getSettings().windowChromeColor;
  return {
    // A strip that draws no background of its own (Windows' Mica) shows the chrome's color by its token.
    bar: drawn ?? hexOf(root.style.getPropertyValue('--tp-chrome-bar')),
    button: button ? getComputedStyle(button).color : null,
    background: back ? getComputedStyle(back).backgroundColor : null,
    scheme: shownBackgroundColor(),
    chromeSet: set !== undefined && !!parseHex(set) && !systemFrame(),
    platform,
    windows: frameNow().platform === 'windows',
  };
}

/**
 * `ui.theme`: the window in Settings' Theme. Its mode on the root (`data-theme`) is the app's (window_platform)
 * and the setting's where it forces one; every text and background pair of the palette in use (theme.ts
 * TEXT_PAIRS, read from the live tokens) reads at MIN_TEXT_CONTRAST, and the chrome's text on its bar; the
 * Settings panel is drawn in the palette's mantle and text; the panes' background is the mode's scheme's;
 * each content frame's color-scheme is the mode. The tab strip's bar, a window button's icon and the
 * window's background are read too, and once read in the other mode as well, each must differ from that
 * reading (`followsOk`, theme-follows.ts): a platform's chrome color that stays in one mode fails it.
 */
export async function themeLook() {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const token = (name: string) => hexOf(style.getPropertyValue(`--tp-${name}`));
  const failing: string[] = [];
  for (const [text, background] of TEXT_PAIRS) {
    const [t, b] = [token(text), token(background)];
    const ratio = t && b ? contrast(parseHex(t)!, parseHex(b)!) : 0;
    if (ratio < MIN_TEXT_CONTRAST) failing.push(`${text} on ${background}: ${ratio.toFixed(2)}`);
  }
  const chromeText = hexOf(root.style.getPropertyValue('--tp-chrome-text'));
  const chromeBar = hexOf(root.style.getPropertyValue('--tp-chrome-bar'));
  const chromeOk = !!chromeText && !!chromeBar && contrast(parseHex(chromeText)!, parseHex(chromeBar)!) >= MIN_TEXT_CONTRAST;
  const panel = document.querySelector<HTMLElement>('.settings-panel');
  const panelOk = !panel || (hexOf(getComputedStyle(panel).backgroundColor) === token('mantle') && hexOf(getComputedStyle(panel).color) === token('text'));
  const theme = root.dataset.theme ?? null;
  const setting = getSettings().theme;
  const { theme: app, active: platformColor } = await appChrome();
  const frames = [...document.querySelectorAll<HTMLIFrameElement>('iframe[data-tp-color-scheme]')];
  const pane = paneBackground();
  const reading = themeReading(root, platformColor);
  const other = theme === 'light' ? readIn.dark : theme === 'dark' ? readIn.light : undefined;
  const stuck = other ? themeNotFollowing(reading, other) : [];
  if (theme) readIn[theme] = reading;
  return {
    theme,
    setting,
    app,
    modeOk: theme === themeMode() && theme === app && (setting === 'system' || setting === theme),
    contrastOk: failing.length === 0,
    failing,
    chromeOk,
    panelOk,
    pane,
    schemeOk: pane === null || pane === shownBackgroundColor(),
    frames: frames.length,
    framesOk: frames.every((f) => f.style.colorScheme === theme),
    base: token('base'),
    chrome: { bar: reading.bar, button: reading.button, background: reading.background },
    // Against the other mode's reading, where there is one yet: the parts that stayed as they were.
    follows: { against: other ? (theme === 'light' ? 'dark' : 'light') : null, stuck },
    followsOk: stuck.length === 0,
  };
}

/**
 * `ui.themeOsSwitch`: under System, the platform's mode switched as the app tells it (`platform-chrome` to
 * this window, the other mode, the platform's colors none), read, then the app's own state sent back and
 * read again. The window follows each: its root's mode, its palette's base, its panes' background.
 */
export async function themeOsSwitch() {
  if (getSettings().theme !== 'system') throw new Error('ui.themeOsSwitch is for Settings\' Theme System');
  const label = getCurrentWebviewWindow().label;
  const real = (await invoke<{ chrome: { active: string | null; inactive: string | null; theme: string } }>('window_platform')).chrome;
  const other = real.theme === 'dark' ? 'light' : 'dark';
  const read = async () => {
    await pause(150);
    await frame();
    return { theme: document.documentElement.dataset.theme ?? null, base: hexOf(getComputedStyle(document.documentElement).getPropertyValue('--tp-base')), pane: paneBackground() };
  };
  const before = await read();
  await emitTo(label, 'platform-chrome', { active: null, inactive: null, theme: other });
  const switched = await read();
  await emitTo(label, 'platform-chrome', real);
  const back = await read();
  return {
    from: real.theme,
    switched: switched.theme,
    back: back.theme,
    followsOk: before.theme === real.theme && switched.theme === other && back.theme === real.theme
      && switched.base !== before.base && back.base === before.base && (before.pane === null || switched.pane !== before.pane) && back.pane === before.pane,
  };
}
