// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { withBrowserArgs } from '../../src/audio/policy';
import { BROWSER_ARGS } from '../../src/generated/contract';

describe('the browser arguments (spec 4.4)', () => {
  it('keep wry\'s defaults, run every sandboxed frame out of process (spec 2.4), and require a user activation before any page makes sound', () => {
    expect(BROWSER_ARGS).toBe('--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --enable-features=IsolateSandboxedIframes ' +
      '--disable-background-timer-throttling ' +
      '--autoplay-policy=document-user-activation-required');
  });

  it('keep a hidden or minimized window parsing at full speed: its panes acknowledge output as they parse it, and a throttled page would stall its programs', () => {
    for (const flag of ['--disable-background-timer-throttling']) {
      expect(BROWSER_ARGS.split(' ')).toContain(flag);
    }
  });

  // One string for Rust, tauri.conf.json and the frontend: src-tauri/contract.json (tests/contract.test.ts).
  // Every window the frontend opens gets it through newWindowOptions, which eslint.config.js requires of
  // each `new WebviewWindow` (it also keeps a self-test run's windows unfocused).

  it('withBrowserArgs adds them to a window\'s options', () => {
    expect(withBrowserArgs({ title: 'x' })).toEqual({ title: 'x', additionalBrowserArgs: BROWSER_ARGS });
  });
});
