/** The vendored xterm's colour pieces, imported by tests/color-transform.test.ts through the vitest aliases `browser/` and `common/`. */
interface TestColor {
  css: string;
  rgba: number;
}

interface TestColorSet {
  foreground: TestColor;
  background: TestColor;
  cursor: TestColor;
  selectionBackgroundTransparent: TestColor;
  selectionBackgroundOpaque: TestColor;
  ansi: TestColor[];
}

declare module 'browser/services/ThemeService' {
  export class ThemeService {
    constructor(options: unknown);
    readonly colors: TestColorSet;
    readonly baseColors: TestColorSet;
    onChangeColors(listener: () => void): { dispose(): void };
    modifyColors(callback: (colors: TestColorSet) => void): void;
    setColorTransform(transform: ((rgb: number) => number) | undefined): void;
    transformRgb(rgb: number): number;
  }
}

declare module 'browser/renderer/shared/CellColorResolver' {
  export class CellColorResolver {
    constructor(terminal: unknown, options: unknown, selection: unknown, decorations: unknown, coreBrowser: unknown, theme: unknown);
    readonly result: { fg: number; bg: number; ext: number };
    resolve(cell: unknown, x: number, y: number, deviceCellWidth: number): void;
  }
}

declare module 'common/buffer/CellData' {
  export class CellData {
    static fromCharData(value: [number, string, number, number]): CellData;
    fg: number;
    bg: number;
    extended: { underlineColor: number };
  }
}
