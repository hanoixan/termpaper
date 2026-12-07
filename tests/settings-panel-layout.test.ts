import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { SettingsPanel } from '../src/settings-panel';
import { SLIDER_THUMB_PX } from '../src/slider';
import { parseSettings } from '../src/settings';

const settings = () => parseSettings('{}');
const style = (file: string) => readFileSync(resolve(__dirname, '../src/styles', file), 'utf8');

/** The labels of the panel's settings, in order. */
function labels(panel: SettingsPanel): string[] {
  return [...panel.element.querySelectorAll<HTMLElement>('.settings-label, .settings-row > span:not(.settings-mono), .settings-expander, .settings-page-options-heading')]
    .map((el) => el.textContent ?? '');
}

function slider(panel: SettingsPanel, label: string): HTMLInputElement {
  const lbl = [...panel.element.querySelectorAll('.settings-label')].find((e) => e.textContent === label)!;
  return lbl.closest('.settings-block')!.querySelector('input[type="range"]')!;
}

/** A pointer event as the engine sends one (jsdom has no PointerEvent). */
function pointer(type: string, x: number, buttons: number, button = 0): MouseEvent {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 5, button, buttons });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  return e;
}

/** The slider laid out from x = 100 to 300 (jsdom lays nothing out). */
function laidOut(input: HTMLInputElement): void {
  input.getBoundingClientRect = () => ({ left: 100, right: 300, width: 200, top: 0, bottom: 10, height: 10, x: 100, y: 0, toJSON: () => ({}) });
}

/** Every panel a test made: closed after it, so no open panel's window listeners outlive its test. */
const made: SettingsPanel[] = [];
const Panel = class extends SettingsPanel {
  constructor(...args: ConstructorParameters<typeof SettingsPanel>) {
    super(...args);
    made.push(this);
  }
};

afterEach(() => {
  for (const panel of made.splice(0)) panel.close();
  document.body.replaceChildren();
});

describe('the Settings panel\'s order', () => {
  it('puts Color override under the colours, then the background in its own section', () => {
    const order = labels(new Panel(vi.fn()));
    const at = (label: string) => order.indexOf(label);
    expect(at('Default text color')).toBeGreaterThan(-1);
    expect(at('Background color')).toBe(at('Default text color') + 1);
    expect(at('Color override')).toBe(at('Background color') + 1);
    expect(order.slice(at('Color override') + 1, at('Color override') + 5)).toEqual(['Temperature', 'Saturation', 'Brightness', 'Contrast']);
    expect(at('Background type')).toBe(at('Contrast') + 1);
    expect(at('Background image')).toBe(at('Background type') + 1);
    expect(at('Background webpage')).toBe(at('Background image') + 1);
    expect(at('Background opacity')).toBe(at('Background webpage') + 1);
    // Page settings (a heading of its own) between the opacity and Screen space, either type's.
    expect(at('Page settings')).toBe(at('Background opacity') + 1);
    expect(at('Screen space')).toBe(at('Page settings') + 1);
    // Animate without a GPU, a webpage's, before the sound.
    expect(at('Animate without a GPU')).toBe(at('Screen space') + 1);
    expect(at('Backgrounds may react to sound')).toBe(at('Animate without a GPU') + 1);
    expect(at('Background has network access')).toBe(at('Backgrounds may react to sound') + 1);
    expect(order).not.toContain('Saturation override');
    expect(order).not.toContain('Brightness override');
  });

  it('keeps Settings > Keyboard\'s key bindings in a fold-out under its heading, collapsed until its heading is clicked', () => {
    const panel = new Panel(vi.fn());
    const group = panel.element.querySelector<HTMLElement>('.settings-group[data-section="keyboard"]')!;
    expect(group.querySelector('.settings-group-heading')!.textContent).toBe('Keyboard');
    const heading = group.querySelector<HTMLButtonElement>('.settings-expander')!;
    expect(heading.textContent).toBe('Key bindings');
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    const section = heading.nextElementSibling as HTMLElement;
    const rows = [...section.querySelectorAll<HTMLElement>('.settings-key-row')];
    expect(rows.length).toBeGreaterThan(3);
    expect(section.hidden).toBe(true);
    heading.click();
    expect(section.hidden).toBe(false);
    for (const row of rows) {
      for (let at: Element | null = row; at && at !== group; at = at.parentElement) expect(at.hasAttribute('hidden')).toBe(false);
    }
  });

  it('keeps Color override collapsed until its heading is clicked', () => {
    const panel = new Panel(vi.fn());
    const heading = [...panel.element.querySelectorAll<HTMLButtonElement>('.settings-expander')].find((h) => h.textContent === 'Color override')!;
    const section = heading.nextElementSibling as HTMLElement;
    expect(section.contains(slider(panel, 'Contrast'))).toBe(true);
    expect(section.hidden).toBe(true);
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    heading.click();
    expect(section.hidden).toBe(false);
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    heading.click();
    expect(section.hidden).toBe(true);
  });

  it('scrolls its settings under a header that stays', () => {
    const panel = new Panel(vi.fn());
    const header = panel.element.querySelector('.settings-header')!;
    const body = panel.element.querySelector('.settings-body')!;
    expect(header.parentElement).toBe(panel.element);
    expect(body.contains(header)).toBe(false);
    const css = style('settings.css');
    const rule = (sel: string) => css.match(new RegExp(`\\n${sel.replace('.', '\\.')} \\{([^}]*)\\}`))?.[1] ?? '';
    expect(rule('.settings-body')).toMatch(/overflow-y:\s*auto/);
    expect(rule('.settings-panel')).not.toMatch(/overflow-y:\s*auto/);
  });
});

describe('the colour overrides\' sliders', () => {
  it('go from -100 to 100 for Saturation and Contrast, each reported as its setting', () => {
    const changed = vi.fn();
    const panel = new Panel(changed);
    panel.loadValues({ ...settings(), overrideSaturation: -30, overrideContrast: 40 });
    for (const [label, key] of [['Saturation', 'overrideSaturation'], ['Contrast', 'overrideContrast']] as const) {
      const input = slider(panel, label);
      expect([input.min, input.max]).toEqual(['-100', '100']);
      input.value = '-60';
      input.dispatchEvent(new Event('input'));
      expect(changed).toHaveBeenLastCalledWith(key, -60);
    }
    expect([slider(panel, 'Brightness').min, slider(panel, 'Brightness').max]).toEqual(['0', '100']);
  });

  it('show the values they are loaded with', () => {
    const panel = new Panel(vi.fn());
    panel.loadValues({ ...settings(), overrideSaturation: -30, overrideContrast: 40, overrideTemperature: 0.25 });
    expect(slider(panel, 'Saturation').value).toBe('-30');
    expect(slider(panel, 'Contrast').value).toBe('40');
    expect(slider(panel, 'Temperature').value).toBe('25');
    const value = (label: string) => slider(panel, label).closest('.settings-block')!.querySelector('.settings-value')!.textContent;
    expect(value('Contrast')).toBe('40%');
    expect(value('Temperature')).toBe('0.25');
  });
});

describe('a slider', () => {
  it('goes back to its default at a double click', () => {
    const changed = vi.fn();
    const panel = new Panel(changed);
    panel.loadValues({ ...settings(), fontSize: 20, overrideTemperature: 0.5, overrideSaturation: -40 });
    slider(panel, 'Font size').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    expect(changed).toHaveBeenLastCalledWith('fontSize', 14);
    expect(slider(panel, 'Font size').value).toBe('14');
    slider(panel, 'Temperature').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    expect(changed).toHaveBeenLastCalledWith('overrideTemperature', 0);
    slider(panel, 'Saturation').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    expect(changed).toHaveBeenLastCalledWith('overrideSaturation', 0);
    slider(panel, 'Brightness').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    expect(changed).toHaveBeenLastCalledWith('overrideBrightnessLevel', 50);
    expect(slider(panel, 'Brightness').value).toBe('50');
    expect(slider(panel, 'Saturation').closest('.settings-block')!.querySelector('.settings-value')!.textContent).toBe('0%');
  });

  it('is dragged by Termpaper: it follows the pointer each way, and stops at the release', () => {
    const changed = vi.fn();
    const panel = new Panel(changed);
    document.body.appendChild(panel.element);
    panel.loadValues(settings());
    const input = slider(panel, 'Contrast');
    laidOut(input);
    const half = SLIDER_THUMB_PX / 2;
    // The thumb's centre runs from left + half to right - half: there, the minimum and the maximum.
    const at = (v: number) => 100 + half + ((v + 100) / 200) * (200 - SLIDER_THUMB_PX);
    const down = pointer('pointerdown', at(50), 1);
    input.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(changed).toHaveBeenLastCalledWith('overrideContrast', 50);
    input.dispatchEvent(pointer('pointermove', at(90), 1));
    expect(changed).toHaveBeenLastCalledWith('overrideContrast', 90);
    // Back the other way, and far past the end.
    input.dispatchEvent(pointer('pointermove', at(-20), 1));
    expect(changed).toHaveBeenLastCalledWith('overrideContrast', -20);
    input.dispatchEvent(pointer('pointermove', 0, 1));
    expect(changed).toHaveBeenLastCalledWith('overrideContrast', -100);
    input.dispatchEvent(pointer('pointerup', 0, 0));
    const calls = changed.mock.calls.length;
    // After the release the pointer moves the slider no more.
    input.dispatchEvent(pointer('pointermove', at(70), 0));
    input.dispatchEvent(pointer('pointermove', at(70), 1));
    expect(changed.mock.calls.length).toBe(calls);
    expect(input.value).toBe('-100');
  });

  it('ends a drag whose release was lost (a move with no button held, the capture lost)', () => {
    const changed = vi.fn();
    const panel = new Panel(changed);
    document.body.appendChild(panel.element);
    const a = slider(panel, 'Contrast');
    const b = slider(panel, 'Saturation');
    laidOut(a);
    laidOut(b);
    a.dispatchEvent(pointer('pointerdown', 200, 1));
    a.dispatchEvent(pointer('pointermove', 150, 0));
    const calls = changed.mock.calls.length;
    a.dispatchEvent(pointer('pointermove', 250, 1));
    expect(changed.mock.calls.length).toBe(calls);
    // The next slider pressed is the one that moves, never the one before.
    b.dispatchEvent(pointer('pointerdown', 120, 1));
    b.dispatchEvent(new Event('lostpointercapture'));
    b.dispatchEvent(pointer('pointermove', 280, 1));
    expect(changed.mock.calls.slice(calls).map((call) => call[0])).toEqual(['overrideSaturation']);
  });

  it('keeps where it is dragged to while the settings are loaded again (a reload from disk)', () => {
    const panel = new Panel(vi.fn());
    document.body.appendChild(panel.element);
    const input = slider(panel, 'Font size');
    laidOut(input);
    input.dispatchEvent(pointer('pointerdown', 290, 1));
    const dragged = input.value;
    panel.loadValues({ ...settings(), fontSize: 9 });
    expect(input.value).toBe(dragged);
    input.dispatchEvent(pointer('pointerup', 290, 0));
    panel.loadValues({ ...settings(), fontSize: 9 });
    expect(input.value).toBe('9');
  });

  it('has the thumb the drag counts on', () => {
    expect(style('settings.css')).toContain(`--tp-slider-thumb: ${SLIDER_THUMB_PX}px`);
  });
});

describe('opening and closing the Settings panel', () => {
  function setup() {
    const terminal = document.createElement('textarea');
    const opener = document.createElement('button');
    const elsewhere = document.createElement('div');
    document.body.append(terminal, opener, elsewhere);
    const panel = new Panel(vi.fn(), { windowOpacity: true, opener });
    document.body.appendChild(panel.element);
    terminal.focus();
    panel.open();
    // A control in the panel takes the keyboard meanwhile.
    slider(panel, 'Font size').focus();
    return { panel, terminal, opener, elsewhere };
  }
  const isOpen = (panel: SettingsPanel) => panel.element.classList.contains('settings-panel-open');

  it('closes at a press of any button outside it, the press going on to what it lands on', () => {
    for (const button of [0, 1, 2]) {
      const { panel, elsewhere } = setup();
      const reached = vi.fn();
      elsewhere.addEventListener('mousedown', reached);
      const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button });
      elsewhere.dispatchEvent(press);
      expect(isOpen(panel)).toBe(false);
      expect(reached).toHaveBeenCalled();
      expect(press.defaultPrevented).toBe(false);
      document.body.replaceChildren();
    }
  });

  it('stays open at a press inside it, or on its own button (which toggles it)', () => {
    const { panel, opener } = setup();
    slider(panel, 'Font size').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    opener.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    expect(isOpen(panel)).toBe(true);
  });

  it('gives the keyboard back to what had it before it opened, at its X or Esc', () => {
    for (const how of ['x', 'esc'] as const) {
      const { panel, terminal } = setup();
      if (how === 'x') panel.element.querySelector<HTMLButtonElement>('.settings-close')!.click();
      else panel.close();
      expect(isOpen(panel)).toBe(false);
      expect(document.activeElement).toBe(terminal);
      document.body.replaceChildren();
    }
  });

  it('does not give the keyboard back to a page: its pane\'s terminal has it', () => {
    const leaf = document.createElement('div');
    const frame = document.createElement('iframe');
    leaf.appendChild(frame);
    const terminal = document.createElement('textarea');
    document.body.append(leaf, terminal);
    const focusPaneOf = vi.fn((el: Element) => { if (leaf.contains(el)) terminal.focus(); });
    const panel = new Panel(vi.fn(), { windowOpacity: true, focusPaneOf });
    document.body.appendChild(panel.element);
    frame.focus();
    expect(document.activeElement).toBe(frame);
    panel.open();
    slider(panel, 'Font size').focus();
    panel.close();
    expect(focusPaneOf).toHaveBeenCalledWith(frame);
    expect(document.activeElement).toBe(terminal);
  });

  it('takes the keyboard when it opens: keys meant for it do not reach the terminal', () => {
    const terminal = document.createElement('textarea');
    document.body.append(terminal);
    const panel = new Panel(vi.fn());
    document.body.appendChild(panel.element);
    terminal.focus();
    panel.open();
    expect(panel.element.contains(document.activeElement)).toBe(true);
  });

  it('closes at Esc, which goes no further (never to the shell), and gives the keyboard back', () => {
    const { panel, terminal } = setup();
    const shell = vi.fn();
    terminal.addEventListener('keydown', shell);
    document.addEventListener('keydown', shell);
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    // Wherever the key lands (the panel's control, or the terminal it came from).
    document.activeElement!.dispatchEvent(esc);
    expect(isOpen(panel)).toBe(false);
    expect(esc.defaultPrevented).toBe(true);
    expect(shell).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(terminal);
    // Closed, Esc is the terminal's again.
    terminal.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(shell).toHaveBeenCalled();
  });

  it('leaves no keyboard on a hidden control after a press outside that moves no focus', async () => {
    const { panel, terminal, elsewhere } = setup();
    // A press whose default is prevented (the title bar's drag) moves no focus.
    elsewhere.addEventListener('mousedown', (e) => e.preventDefault());
    elsewhere.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    expect(isOpen(panel)).toBe(false);
    expect(panel.element.contains(document.activeElement)).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(document.activeElement).toBe(terminal);
  });

  it('lets a press outside that takes the keyboard keep it', async () => {
    const { panel } = setup();
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.addEventListener('mousedown', () => field.focus());
    field.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    await new Promise((r) => setTimeout(r, 0));
    expect(isOpen(panel)).toBe(false);
    expect(document.activeElement).toBe(field);
  });

  it('closes at a press in a program\'s page (its frame takes the keyboard), leaving the page as it is', async () => {
    const { panel } = setup();
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    frame.focus();
    window.dispatchEvent(new Event('blur'));
    await new Promise((r) => setTimeout(r, 0));
    expect(isOpen(panel)).toBe(false);
    expect(document.activeElement).toBe(frame);
  });

  it('stays open when the window loses the keyboard to another program', async () => {
    const { panel } = setup();
    window.dispatchEvent(new Event('blur'));
    await new Promise((r) => setTimeout(r, 0));
    expect(isOpen(panel)).toBe(true);
  });
});
