import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CANVAS_POLICY } from '../src/canvas/page';
import { LINE_FEED_POLICY } from '../src/protocol/handlers/line-feed';

const conf = JSON.parse(readFileSync(resolve(__dirname, '../src-tauri/tauri.conf.json'), 'utf8'));
const security = conf.app.security;

type Policy = Record<string, string[]>;

function parse(policy: string): Policy {
  const out: Policy = {};
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) out[name] = sources;
  }
  return out;
}

/** Tauri's CSP may be a string or a map of directive to sources (a string or a list). */
function fromConfig(csp: unknown): Policy {
  if (typeof csp === 'string') return parse(csp);
  const out: Policy = {};
  for (const [name, sources] of Object.entries(csp as Record<string, string | string[]>)) {
    out[name] = Array.isArray(sources) ? sources : sources.split(/\s+/).filter(Boolean);
  }
  return out;
}

const FETCH_FALLBACK: Record<string, string> = { 'worker-src': 'script-src' };

function sourcesFor(policy: Policy, directive: string): string[] | undefined {
  return policy[directive] ?? (FETCH_FALLBACK[directive] && policy[FETCH_FALLBACK[directive]]) ?? policy['default-src'];
}

describe('the app content security policy (tauri.conf.json)', () => {
  it('uses the Tauri 2 config schema', () => {
    expect(conf.$schema).toBe('https://schema.tauri.app/config/2');
  });

  it('is set, and Tauri leaves it as written', () => {
    expect(security.csp).toBeTruthy();
    // Tauri would add nonces for index.html's <style>, which turns 'unsafe-inline' off for style-src,
    // and with it the inline styles of every page (they inherit this policy, see below).
    expect(security.dangerousDisableAssetCspModification).toBe(true);
  });

  it('refuses everything not listed, plugins, base changes and form posts', () => {
    const app = fromConfig(security.csp);
    expect(app['default-src']).toEqual(["'self'"]);
    expect(app['object-src']).toEqual(["'none'"]);
    expect(app['base-uri']).toEqual(["'self'"]);
    expect(app['form-action']).toEqual(["'none'"]);
    expect(app['connect-src']).toEqual(expect.arrayContaining(['ipc:', 'http://ipc.localhost']));
    for (const sources of Object.values(app)) {
      expect(sources).not.toContain('*');
      expect(sources).not.toContain("'unsafe-eval'");
      expect(sources.some((s) => /^https?:$/.test(s))).toBe(false);
    }
  });

  // srcdoc pages inherit the embedding document's policy as well as their own <meta> policy, and a
  // resource loads only if both allow it: the app policy must allow everything the page policies do.
  it.each([['line feed', LINE_FEED_POLICY], ['canvas', CANVAS_POLICY]])('allows what %s pages may load', (_, page) => {
    const app = fromConfig(security.csp);
    for (const [directive, sources] of Object.entries(parse(page))) {
      if (directive === 'default-src') continue;
      for (const source of sources) {
        if (source === "'none'") continue;
        expect(sourcesFor(app, directive), `${directive} ${source}`).toContain(source);
      }
    }
  });

  it('keeps the dev server reachable only in the dev policy', () => {
    const dev = fromConfig(security.devCsp);
    expect(dev['connect-src']).toEqual(expect.arrayContaining(['ipc:', 'http://ipc.localhost', 'ws://localhost:5173']));
    expect(fromConfig(security.csp)['connect-src']).not.toContain('ws://localhost:5173');
  });
});
