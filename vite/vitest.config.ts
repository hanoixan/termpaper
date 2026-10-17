import { defineConfig } from 'vitest/config';
import { xtermAlias } from './xterm-alias';

export default defineConfig({
  resolve: { alias: xtermAlias },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts'],
    passWithNoTests: true,
  },
});
