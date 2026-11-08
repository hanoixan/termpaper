// The harness's page (harness/ui), built into harness/dist, which harness/src-tauri embeds
// (npm run build:harness-ui, the harness's beforeBuildCommand).
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  root: fileURLToPath(new URL('./ui', import.meta.url)),
  clearScreen: false,
  build: {
    outDir: fileURLToPath(new URL('./dist', import.meta.url)),
    emptyOutDir: true,
  },
});
