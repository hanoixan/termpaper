import { defineConfig } from "vite";
import { xtermAlias } from "./xterm-alias";
import { appVersion } from "./app-version";
import { runtimeString } from "./runtime-string";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig(async ({ mode }) => ({
  clearScreen: false,
  // The dev harness's side of the page (src/dev-harness), only in its development build (npm run
  // build:dev-harness): every other build leaves it out of the bundle (scripts/check-no-harness.mjs).
  // The app's version (package.json's, which tauri.conf.json and Cargo.toml match), for XTVERSION's answer.
  define: { __DEV_HARNESS__: JSON.stringify(mode === 'dev-harness'), __APP_VERSION__: JSON.stringify(appVersion()) },
  resolve: { alias: xtermAlias },
  plugins: [runtimeString()],
  server: {
    port: 5173,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 5174,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
}));
