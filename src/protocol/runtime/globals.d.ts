// What the runtime's scripts share: the page's window.termpaper (base.ts makes it), and the values the app
// puts into a script's text (page-runtime.ts).
interface Window {
  termpaper: any;
}
declare const __MAX_DROP_BYTES__: number;
