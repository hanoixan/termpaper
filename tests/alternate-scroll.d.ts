/** The vendored xterm's alternate scroll rule, imported by tests/alternate-scroll.test.ts through the vitest alias `browser/`. */

declare module 'browser/input/AlternateScroll' {
  export interface IAlternateScrollState {
    readonly hasScrollback: boolean;
    readonly alternateScroll: boolean;
    readonly mouseDeclined: boolean;
  }
  export function wheelSendsArrows(state: IAlternateScrollState): boolean;
}
