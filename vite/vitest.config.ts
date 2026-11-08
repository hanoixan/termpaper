import { defineConfig } from 'vitest/config';
import { xtermAlias } from './xterm-alias';

export default defineConfig({
  resolve: { alias: xtermAlias },
  define: { __DEV_HARNESS__: 'false' },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts'],
    // jsdom's gaps stubbed, and console output failing the test that made it.
    setupFiles: ['tests/setup.ts'],
    passWithNoTests: true,
  },
});
