/** The vendored xterm core, imported by tests through the vitest alias `common/`. */
declare module 'common/CoreTerminal' {
  interface TestLine {
    translateToString(trimRight?: boolean): string;
    readonly isWrapped: boolean;
  }
  export class CoreTerminal {
    constructor(options: Record<string, unknown>);
    write(data: string, callback?: () => void): void;
    resize(cols: number, rows: number): void;
    readonly buffers: {
      active: { x: number; y: number; ybase: number; lines: { length: number; get(i: number): TestLine | undefined } };
    };
    readonly drawPen: object | null;
    setDrawPen(pen: object | null): void;
    drawRect(rows: number, cols: number): void;
    getCellBinding(line: number, col: number): readonly [number, number, number] | undefined;
    boundHandles(): Set<number>;
    boundLines(start?: number, end?: number): Map<number, number>;
    boundRowsBack(): Map<number, number>;
    dispose(): void;
  }
}
