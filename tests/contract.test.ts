// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as generated from '../src/generated/contract';
import { withBrowserArgs } from '../src/audio/policy';
import { CAPTURE_CLASS } from '../src/freeze/screen-capture';
import { OUTPUT_HIGH_WATER, READ_CHUNK } from '../src/output-flow';

const read = (path: string) => JSON.parse(readFileSync(resolve(__dirname, '..', path), 'utf8'));
const contract = read('src-tauri/contract.json');

describe('src-tauri/contract.json, what the frontend and Rust share', () => {
  it('is what src/generated/contract.ts holds (src-tauri/build.rs writes it; a cargo build brings it up to date)', () => {
    const values: Record<string, unknown> = {};
    for (const [name, constant] of Object.entries<{ value: unknown }>(contract.constants)) {
      values[name] = Array.isArray(constant.value) ? constant.value.join(' ') : constant.value;
    }
    const { APP_COMMANDS, SELF_TEST_COMMANDS, EXPERIMENTAL_FLAGS, ...constants } = generated;
    expect(constants).toEqual(values);
    expect(EXPERIMENTAL_FLAGS).toEqual(contract.experimental.flags);
    expect(APP_COMMANDS).toEqual(contract.commands.app);
    expect(SELF_TEST_COMMANDS).toEqual(contract.commands.selfTest);
  });

  it('is what the frontend uses', () => {
    expect(withBrowserArgs({ title: 'x' })).toEqual({ title: 'x', additionalBrowserArgs: generated.BROWSER_ARGS });
    expect(CAPTURE_CLASS).toBe(generated.CAPTURE_CLASS);
    expect([OUTPUT_HIGH_WATER, READ_CHUNK]).toEqual([generated.OUTPUT_HIGH_WATER, generated.READ_CHUNK]);
  });

  it('gives every window tauri.conf.json opens the browser arguments (build.rs refuses a build otherwise)', () => {
    const conf = read('src-tauri/tauri.conf.json');
    expect(conf.app.windows.length).toBeGreaterThan(0);
    for (const window of conf.app.windows) expect(window.additionalBrowserArgs).toBe(generated.BROWSER_ARGS);
  });

  it('names each command once, the self-test ones with their prefix and the app\'s without', () => {
    const { app, selfTest } = contract.commands as { app: string[]; selfTest: string[] };
    expect(new Set([...app, ...selfTest]).size).toBe(app.length + selfTest.length);
    expect(selfTest.every((c) => c.startsWith('selftest_'))).toBe(true);
    expect(app.some((c) => c.startsWith('selftest_') || c.startsWith('self_test_'))).toBe(false);
  });
});
