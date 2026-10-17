import { fileURLToPath } from 'node:url';

const out = (path: string) => fileURLToPath(new URL(`../vendor/xterm/out/${path}`, import.meta.url));

/** Resolve xterm and its WebGL addon to the vendored build (vendor/xterm/PATCHES.md). */
export const xtermAlias = [
  { find: /^@xterm\/xterm$/, replacement: out('src/browser/public/Terminal.js') },
  { find: /^@xterm\/addon-webgl$/, replacement: out('addon-webgl/WebglAddon.js') },
  { find: /^common\//, replacement: out('src/common/') },
  { find: /^browser\//, replacement: out('src/browser/') },
  { find: /^xterm-webgl\//, replacement: out('addon-webgl/') },
];
