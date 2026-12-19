import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EXPERIMENTAL_FLAGS, type ExperimentalFlag, type ExperimentalId } from '../src/generated/contract';
import {
  experimentalFlags, freezeExperimental, isExperimentalEnabled, resetExperimentalForTests, setExperimentalFlagsForTests,
} from '../src/experimental';
import { getSettings, parseSettings, updateSetting } from '../src/settings';
import { stableStringify } from '../src/layout';
import { SettingsPanel } from '../src/settings-panel';

/** A flag for the tests alone: none ships for them. */
const TEST_FLAG: ExperimentalFlag = { id: 'testFlag', label: 'Test flag', description: 'Exercises the Experimental section.', sides: ['ts'] };
const testFlag = 'testFlag' as ExperimentalId;

afterEach(() => {
  setExperimentalFlagsForTests(null);
  resetExperimentalForTests();
});

describe('the experimental registry', () => {
  it('is contract.json\'s experimental.flags, each with an id, a label, a description and its sides', () => {
    const contract = JSON.parse(readFileSync(resolve(__dirname, '..', 'src-tauri/contract.json'), 'utf8'));
    expect(EXPERIMENTAL_FLAGS).toEqual(contract.experimental.flags);
    expect(experimentalFlags()).toBe(EXPERIMENTAL_FLAGS);
    const ids = new Set<string>();
    for (const flag of experimentalFlags()) {
      expect(flag.id).toMatch(/^[a-z][A-Za-z0-9]*$/);
      expect(ids.has(flag.id)).toBe(false);
      ids.add(flag.id);
      expect(flag.label.trim()).not.toBe('');
      expect(flag.description.trim()).not.toBe('');
      expect(flag.sides.length).toBeGreaterThan(0);
    }
  });

  it('declares the five audit features, each off by default', () => {
    expect(EXPERIMENTAL_FLAGS.map((f: ExperimentalFlag) => f.id)).toEqual(['commandBlocks', 'recipes', 'hints', 'sshHosts', 'themes']);
  });

  it('ships no flag for the tests', () => {
    expect(EXPERIMENTAL_FLAGS.map((f: ExperimentalFlag) => f.id)).not.toContain('testFlag');
  });
});

describe('an experimental flag', () => {
  it('is off by default: in the settings, and for the run', () => {
    setExperimentalFlagsForTests([TEST_FLAG]);
    expect(parseSettings('{}').experimental).toEqual({ testFlag: false });
    expect(isExperimentalEnabled(testFlag)).toBe(false);
    freezeExperimental({});
    expect(isExperimentalEnabled(testFlag)).toBe(false);
    freezeExperimental(undefined);
    expect(isExperimentalEnabled(testFlag)).toBe(false);
  });

  it('shows in the settings file, under experimental, at its default', () => {
    setExperimentalFlagsForTests([TEST_FLAG]);
    expect(JSON.parse(stableStringify(parseSettings('{}'))).experimental).toEqual({ testFlag: false });
  });

  it('keeps what the run started with: a later change of the settings is for the next start', () => {
    setExperimentalFlagsForTests([TEST_FLAG]);
    freezeExperimental({ testFlag: true });
    expect(isExperimentalEnabled(testFlag)).toBe(true);
    // A second freeze (another start-up path) is refused.
    freezeExperimental({ testFlag: false });
    expect(isExperimentalEnabled(testFlag)).toBe(true);
    // Settings changed in the panel or the file.
    updateSetting('experimental', { testFlag: false });
    expect(getSettings().experimental).toEqual({ testFlag: false });
    expect(isExperimentalEnabled(testFlag)).toBe(true);
  });

  it('is on only for true', () => {
    setExperimentalFlagsForTests([TEST_FLAG]);
    freezeExperimental({ testFlag: 'yes' });
    expect(isExperimentalEnabled(testFlag)).toBe(false);
  });

  it('keeps and ignores ids no flag declares', () => {
    setExperimentalFlagsForTests([TEST_FLAG]);
    const parsed = parseSettings('{"experimental":{"goneFlag":true,"later":{"x":1},"testFlag":"yes"}}');
    // Kept as they were, so a save writes them back; the declared one of its type or its default.
    expect(parsed.experimental).toEqual({ goneFlag: true, later: { x: 1 }, testFlag: false });
    expect(JSON.parse(stableStringify(parsed)).experimental.goneFlag).toBe(true);
    freezeExperimental({ goneFlag: true });
    expect(isExperimentalEnabled('goneFlag' as ExperimentalId)).toBe(false);
  });

  it('reads a section that is not an object as every flag at its default', () => {
    setExperimentalFlagsForTests([TEST_FLAG]);
    for (const raw of ['{"experimental":true}', '{"experimental":[true]}', '{"experimental":null}']) {
      expect(parseSettings(raw).experimental).toEqual({ testFlag: false });
    }
  });
});

describe('Settings\' Experimental section', () => {
  const groups = (panel: SettingsPanel) => [...panel.element.querySelectorAll<HTMLElement>('.settings-body > .settings-group')];
  const tocNames = (panel: SettingsPanel) => [...panel.element.querySelectorAll('.settings-toc-item, .settings-toc button, .settings-toc a')]
    .map((e) => e.textContent);

  it('is not shown with no flags', () => {
    setExperimentalFlagsForTests([]);
    const panel = new SettingsPanel(vi.fn());
    expect(groups(panel).some((g) => g.dataset.section === 'experimental')).toBe(false);
    expect(panel.element.textContent).not.toContain('Experimental');
  });

  it('sits just before About, after Updates where shown, titled Experimental, one toggle per flag with its description and the restart note', () => {
    setExperimentalFlagsForTests([TEST_FLAG]);
    const panel = new SettingsPanel(vi.fn());
    const all = groups(panel);
    const sections = all.map((g) => g.dataset.section);
    const at = sections.indexOf('experimental');
    expect(sections[at + 1]).toBe('about');
    expect(at).toBe(sections.length - 2);
    if (sections.includes('updates')) expect(sections[at - 1]).toBe('updates');
    const last = all[at]!;
    expect(last.dataset.section).toBe('experimental');
    expect(last.querySelector('.settings-group-heading')!.textContent).toBe('Experimental');
    expect(tocNames(panel)).toContain('Experimental');
    const row = last.querySelector<HTMLElement>('[data-key="experimental.testFlag"]')!;
    expect(row.textContent).toContain('Test flag');
    expect(row.querySelector<HTMLInputElement>('input[type="checkbox"]')).not.toBeNull();
    expect(last.textContent).toContain('Exercises the Experimental section.');
    expect(last.textContent).toContain('Takes effect when Termpaper next starts.');
  });

  it('shows the saved value, and saves a change with the ids it does not know', () => {
    setExperimentalFlagsForTests([TEST_FLAG]);
    const changed = vi.fn();
    const panel = new SettingsPanel(changed);
    const settings = parseSettings('{"experimental":{"goneFlag":true,"testFlag":true}}');
    panel.loadValues(settings);
    const box = panel.element.querySelector<HTMLInputElement>('[data-setting="experimental.testFlag"]')!;
    expect(box.checked).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenLastCalledWith('experimental', { goneFlag: true, testFlag: false });
  });

  it('is found by the search, as other settings are', () => {
    setExperimentalFlagsForTests([TEST_FLAG]);
    const panel = new SettingsPanel(vi.fn());
    panel.loadValues(parseSettings('{}'));
    const row = panel.element.querySelector<HTMLElement>('[data-key="experimental.testFlag"]')!;
    const hidden = (el: Element) => el.classList.contains('settings-search-hidden');
    panel.applySearch('test flag');
    expect(hidden(row)).toBe(false);
    expect(hidden(panel.element.querySelector('[data-key="fontSize"]')!)).toBe(true);
    panel.applySearch('experimental');
    expect(hidden(row)).toBe(false);
    panel.applySearch('font size');
    expect(hidden(row)).toBe(true);
    panel.applySearch('');
    expect(hidden(row)).toBe(false);
  });
});
