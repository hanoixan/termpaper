/**
 * The vendored xterm's canvas-mode API (vendor/xterm/PATCHES.md), added to the
 * npm typings that Termpaper's type check uses.
 */
import type { ITextureProvider } from './provider';
import type { CellHit, DrawPen } from './types';
import type { ContentLayers } from '../segment-manager';

declare module '@xterm/xterm' {
  interface ITerminalOptions {
    /** How long a blinking cursor is shown, then hidden, in ms (patch 28). */
    cursorBlinkInterval?: number;
  }

  interface Terminal {
    readonly drawPen: DrawPen | null;
    setDrawPen(pen: DrawPen | null): void;
    /** RFC 9.5: rows of spaces with the current pen; the cursor ends below, at the starting column. */
    drawRect(rows: number, cols: number): void;
    /** [handle, row offset, column offset] of the cell at absolute buffer line `line`, if bound. */
    getCellBinding(line: number, col: number): readonly [number, number, number] | undefined;
    /** Every texture handle bound in any cell of either buffer, scrollback included (spec 2.5). */
    boundHandles(): Set<number>;
    /** RFC 3.8: each handle bound in lines [start, end) of the active buffer, and the last line holding it (patch 18). */
    boundLines(start?: number, end?: number): Map<number, number>;
    /** RFC 3.8: each handle's rows back from the bottom of its buffer, the normal one even while the alternate is shown (patch 18). */
    boundRowsBack(): Map<number, number>;
    /** RFC 9.11: the buffer cell under a viewport point, or undefined (vendor/xterm/PATCHES.md, patch 14). */
    cellAt(clientX: number, clientY: number): CellHit | undefined;
    /** The cell size in CSS and in device pixels, undefined before the terminal is opened (patch 20). */
    cellSize(): { css: { width: number; height: number }; device: { width: number; height: number } } | undefined;
    /** Hold rendering (the screen keeps the last frame drawn), or let it go on with a full redraw (patch 23). */
    holdRendering(on: boolean): void;
    /** Stop the mouse and focus reports a program asked for, the mouse encoding back to the default (patch 32). */
    resetReportModes(): void;
    /** Every color drawn through `transform` (0xRRGGBB in and out, cached per color), or none (patch 25). */
    setColorTransform(transform: ((rgb: number) => number) | undefined): void;
    /** The colors the program set (OSC 4, 10, 11, 12) and still has, as set, before the transform (patch 25). */
    programColors(): { slot: number | 'foreground' | 'background' | 'cursor'; rgb: number }[];
    /** RFC 8.1: delete normal-buffer lines above the cursor; false when refused (vendor/xterm/PATCHES.md, patch 15). */
    deleteLines(start: number, count: number): boolean;
    /** RFC 9.8: blank every cell bound to `handles`; the normal-buffer lines changed (patch 16). */
    eraseBound(handles: ReadonlySet<number>): number[];
    /** RFC 8: blank normal-buffer lines `start` … `start + count − 1` (patch 16). */
    eraseLines(start: number, count: number): void;
    /** Hide scrollback rows from the display, keeping them in the buffer; undefined when refused (patch 40). */
    registerFold(start: IMarker, count: number): IFold | undefined;
    /** A fold was made or undone (patch 40). */
    readonly onFoldsChanged: IEvent<void>;
    /** The rows about to leave the normal buffer's scrollback, the oldest first, as scrollback records (patch 41). */
    readonly onScrollbackTrim: IEvent<string[]>;
    /** The normal buffer's scrollback cleared: ED 3, a reset, a clear of the buffer (patch 41). */
    readonly onScrollbackClear: IEvent<void>;
    /** Rows at the normal buffer's top put back with prependScrollback and not yet trimmed or released (patch 41). */
    readonly prependedScrollback: number;
    /** Records put back at the normal buffer's top, the oldest first, the view kept; the rows put back (patch 41). */
    prependScrollback(records: string[]): number;
    /** The rows put back dropped, untold; how many (patch 41). */
    releaseScrollback(): number;
  }

  /** Folded scrollback rows; dispose unfolds them (patch 40). */
  interface IFold extends IDisposable {
    readonly marker: IMarker;
    readonly count: number;
    readonly isDisposed: boolean;
    readonly onDispose: IEvent<void>;
  }
}

declare module '@xterm/addon-webgl' {
  interface WebglAddon {
    /** Termpaper canvas mode: the textures bound cells draw (vendor/xterm/PATCHES.md). */
    setTextureProvider(provider: ITextureProvider | undefined): void;
    /** Termpaper canvas mode: draw the default background transparent (a background image shows through). */
    setTransparentBackground(on: boolean): void;
    /** Termpaper line feed content under and over the text (RFC 8.4, vendor patch 34). */
    setContentLayers(layers: ContentLayers | undefined): void;
  }
}
