// import.meta.env (DEV: a dev server or test run, not a release build), as Vite defines it.
/// <reference types="vite/client" />

/** A development build for the dev harness (vite/vite.config.ts, mode dev-harness); false in every other build. */
declare const __DEV_HARNESS__: boolean;
/** The app's version, package.json's (vite/app-version.ts). */
declare const __APP_VERSION__: string;
/** A page runtime script's code, its types stripped (vite/runtime-string.ts). */
declare module '*?runtime' {
  const code: string;
  export default code;
}
