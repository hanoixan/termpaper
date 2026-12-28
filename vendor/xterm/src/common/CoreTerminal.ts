/**
 * Copyright (c) 2014-2020 The xterm.js authors. All rights reserved.
 * Copyright (c) 2012-2013, Christopher Jeffrey (MIT License)
 * @license MIT
 *
 * Originally forked from (with the author's permission):
 *   Fabrice Bellard's javascript vt100 for jslinux:
 *   http://bellard.org/jslinux/
 *   Copyright (c) 2011 Fabrice Bellard
 *   The original design remains. The terminal itself
 *   has been extended to include xterm CSI codes, among
 *   other features.
 *
 * Terminal Emulation References:
 *   http://vt100.net/
 *   http://invisible-island.net/xterm/ctlseqs/ctlseqs.txt
 *   http://invisible-island.net/xterm/ctlseqs/ctlseqs.html
 *   http://invisible-island.net/vttest/
 *   http://www.inwap.com/pdp10/ansicode.txt
 *   http://linux.die.net/man/4/console_codes
 *   http://linux.die.net/man/7/urxvt
 */

import { Disposable, MutableDisposable, toDisposable } from 'common/Lifecycle';
import { IInstantiationService, IOptionsService, IBufferService, ILogService, ICharsetService, ICoreService, ICoreMouseService, IUnicodeService, LogLevelEnum, ITerminalOptions, IOscLinkService } from 'common/services/Services';
import { InstantiationService } from 'common/services/InstantiationService';
import { LogService } from 'common/services/LogService';
import { BufferService, MINIMUM_COLS, MINIMUM_ROWS } from 'common/services/BufferService';
import { OptionsService } from 'common/services/OptionsService';
import { IDisposable, IAttributeData, IMarker, ICoreTerminal, IScrollEvent, ScrollSource } from 'common/Types';
import { CoreService } from 'common/services/CoreService';
import { EventEmitter, IEvent, forwardEvent } from 'common/EventEmitter';
import { CoreMouseService } from 'common/services/CoreMouseService';
import { UnicodeService } from 'common/services/UnicodeService';
import { CharsetService } from 'common/services/CharsetService';
import { updateWindowsModeWrappedState } from 'common/WindowsMode';
import { IFunctionIdentifier, IParams } from 'common/parser/Types';
import { IBufferSet, IFoldState } from 'common/buffer/Types';
import { InputHandler } from 'common/InputHandler';
import { WriteBuffer } from 'common/input/WriteBuffer';
import { OscLinkService } from 'common/services/OscLinkService';
import { IDrawPen } from 'common/canvas/Types';
import { CellData } from 'common/buffer/CellData';
import { BgFlags } from 'common/buffer/Constants';
import { DEFAULT_ATTR_DATA } from 'common/buffer/BufferLine';  // Termpaper (RFC 8.1)
import type { IBufferLine } from 'common/Types';  // Termpaper canvas mode (RFC 9.8)

// Only trigger this warning a single time per session
let hasWriteSyncWarnHappened = false;

export abstract class CoreTerminal extends Disposable implements ICoreTerminal {
  protected readonly _instantiationService: IInstantiationService;
  protected readonly _bufferService: IBufferService;
  protected readonly _logService: ILogService;
  protected readonly _charsetService: ICharsetService;
  protected readonly _oscLinkService: IOscLinkService;

  public readonly coreMouseService: ICoreMouseService;
  public readonly coreService: ICoreService;
  public readonly unicodeService: IUnicodeService;
  public readonly optionsService: IOptionsService;

  protected _inputHandler: InputHandler;
  private _writeBuffer: WriteBuffer;
  private _windowsWrappingHeuristics = this.register(new MutableDisposable());

  private readonly _onBinary = this.register(new EventEmitter<string>());
  public readonly onBinary = this._onBinary.event;
  private readonly _onData = this.register(new EventEmitter<string>());
  public readonly onData = this._onData.event;
  protected _onLineFeed = this.register(new EventEmitter<void>());
  public readonly onLineFeed = this._onLineFeed.event;
  private readonly _onResize = this.register(new EventEmitter<{ cols: number, rows: number }>());
  public readonly onResize = this._onResize.event;
  protected readonly _onWriteParsed = this.register(new EventEmitter<void>());
  public readonly onWriteParsed = this._onWriteParsed.event;
  // Termpaper (patch 40): a fold was made or undone.
  protected readonly _onFoldsChanged = this.register(new EventEmitter<void>());
  public readonly onFoldsChanged = this._onFoldsChanged.event;
  // Termpaper (patch 41): rows put back at the normal buffer's top, or released from it.
  protected readonly _onScrollbackPrepended = this.register(new EventEmitter<void>());
  public readonly onScrollbackPrepended = this._onScrollbackPrepended.event;
  // Termpaper (patch 41): the normal buffer's rows leaving its scrollback (records), and its clears.
  public get onScrollbackTrim(): IEvent<string[]> { return (this._bufferService as BufferService).onScrollbackTrim; }
  public get onScrollbackClear(): IEvent<void> { return (this._bufferService as BufferService).onScrollbackClear; }

  /**
   * Internally we track the source of the scroll but this is meaningless outside the library so
   * it's filtered out.
   */
  protected _onScrollApi?: EventEmitter<number, void>;
  protected _onScroll = this.register(new EventEmitter<IScrollEvent, void>());
  public get onScroll(): IEvent<number, void> {
    if (!this._onScrollApi) {
      this._onScrollApi = this.register(new EventEmitter<number, void>());
      this._onScroll.event(ev => {
        this._onScrollApi?.fire(ev.position);
      });
    }
    return this._onScrollApi.event;
  }

  // Termpaper canvas mode (RFC 9).
  public get drawPen(): IDrawPen | null {
    return this._inputHandler.drawPen.pen;
  }

  public setDrawPen(pen: IDrawPen | null): void {
    this._inputHandler.drawPen.set(pen);
  }

  /** Termpaper canvas mode (RFC 9.5): `dr`, written with the current pen. */
  public drawRect(rows: number, cols: number): void {
    this._inputHandler.drawRect(rows, cols);
  }

  /** [handle, row offset, column offset] of the cell at absolute buffer line `line`, if it is bound. */
  public getCellBinding(line: number, col: number): [number, number, number] | undefined {
    const bufferLine = this._bufferService.buffer.lines.get(line);
    if (!bufferLine || col < 0 || col >= bufferLine.length) return undefined;
    const cell = bufferLine.loadCell(col, new CellData());
    if (!(cell.bg & BgFlags.HAS_EXTENDED) || !cell.extended.texHandle) return undefined;
    return [cell.extended.texHandle, cell.extended.texRow, cell.extended.texCol];
  }

  /** Termpaper canvas mode (RFC 9): every texture handle bound in any cell of the normal and alternate buffers, scrollback included (spec 2.5). */
  public boundHandles(): Set<number> {
    const handles = new Set<number>();
    const cell = new CellData();
    for (const buffer of [this._bufferService.buffers.normal, this._bufferService.buffers.alt]) {
      for (let y = 0; y < buffer.lines.length; y++) {
        const line = buffer.lines.get(y);
        if (!line) continue;
        for (let x = 0; x < line.length; x++) {
          if (!(line.getBg(x) & BgFlags.HAS_EXTENDED)) continue;
          line.loadCell(x, cell);
          if (cell.extended.texHandle) handles.add(cell.extended.texHandle);
        }
      }
    }
    return handles;
  }

  // Termpaper (RFC 3.8)
  /**
   * Termpaper (RFC 3.8, live pages): for each texture handle bound in lines
   * `start` … `end − 1` of the active buffer (absolute, scrollback included),
   * the last of those lines that holds it. Termpaper ranks live canvases by
   * how far back their cells are, and whether any is on screen.
   */
  public boundLines(start: number = 0, end: number = Infinity): Map<number, number> {
    const lines = new Map<number, number>();
    const cell = new CellData();
    const buffer = this._bufferService.buffer;
    const last = Math.min(end, buffer.lines.length);
    for (let y = Math.max(0, start); y < last; y++) {
      const line = buffer.lines.get(y);
      if (!line) continue;
      for (let x = 0; x < line.length; x++) {
        if (!(line.getBg(x) & BgFlags.HAS_EXTENDED)) continue;
        line.loadCell(x, cell);
        if (cell.extended.texHandle) lines.set(cell.extended.texHandle, y);
      }
    }
    return lines;
  }

  /**
   * Termpaper (RFC 3.8, live pages): for each texture handle bound in the
   * normal buffer, and in the alternate buffer while it is active, the rows
   * from its lowest bound line to the bottom of that buffer (the fewest, when
   * both hold it). The normal buffer counts while the alternate one is shown,
   * so a full-screen program does not make the scrollback's pages look near.
   */
  public boundRowsBack(): Map<number, number> {
    const back = new Map<number, number>();
    const cell = new CellData();
    const { normal, alt, active } = this._bufferService.buffers;
    for (const buffer of active === alt ? [normal, alt] : [normal]) {
      for (let y = 0; y < buffer.lines.length; y++) {
        const line = buffer.lines.get(y);
        if (!line) continue;
        for (let x = 0; x < line.length; x++) {
          if (!(line.getBg(x) & BgFlags.HAS_EXTENDED)) continue;
          line.loadCell(x, cell);
          const handle = cell.extended.texHandle;
          if (!handle) continue;
          const rows = buffer.lines.length - 1 - y;
          if (rows < (back.get(handle) ?? Infinity)) back.set(handle, rows);
        }
      }
    }
    return back;
  }

  // Termpaper (RFC 8.1)
  /**
   * Termpaper (RFC 8.1, collapsing rows): delete `count` lines of the normal
   * buffer from absolute line `start`, all above the cursor's line. What is
   * below moves up. The scrollback gives up lines first; blank lines are added
   * at the bottom for the rest, so the screen keeps its rows. The cursor, the
   * saved cursor (an absolute line) and the viewport follow; markers follow
   * through the line list's delete event (those inside the range are
   * disposed). The line after the deleted ones loses its wrapped flag, since
   * what it continued is gone.
   * Called at a prompt mark, when no draw run is open. False, and nothing
   * changes, when the normal buffer is not active or the range is not above
   * the cursor.
   */
  public deleteLines(start: number, count: number): boolean {
    const buffers = this._bufferService.buffers;
    const buffer = buffers.normal;
    if (buffers.active !== buffer) return false;
    if (!Number.isInteger(start) || !Number.isInteger(count) || start < 0 || count < 1) return false;
    const cursor = buffer.ybase + buffer.y;
    if (start + count > cursor) return false;
    const atBottom = buffer.ydisp === buffer.ybase;
    const viewTop = buffer.ydisp;
    const saved = buffer.savedY;  // absolute, as InputHandler.saveCursor stores it
    buffer.lines.splice(start, count);
    const fromScrollback = Math.min(count, buffer.ybase);
    buffer.ybase -= fromScrollback;
    for (let i = fromScrollback; i < count; i++) buffer.lines.push(buffer.getBlankLine(DEFAULT_ATTR_DATA));
    buffer.y = cursor - count - buffer.ybase;
    const savedNow = saved >= start + count ? saved - count : Math.min(saved, start);
    buffer.savedY = Math.max(0, savedNow);
    buffer.checkFolds();  // Termpaper (patch 40)
    if (atBottom) {
      buffer.ydisp = buffer.ybase;
    } else {
      const above = Math.max(0, Math.min(count, viewTop - start));
      buffer.ydisp = Math.max(0, Math.min(buffer.ybase, viewTop - above));
    }
    const next = buffer.lines.get(start);
    if (next) next.isWrapped = false;
    return true;
  }

  /**
   * Termpaper (patch 40): hides `count` rows from `marker.line` from the display,
   * keeping them in the buffer. Undefined on the alternate buffer, or when the
   * rows are not all in the scrollback or overlap another fold.
   */
  public registerFold(marker: IMarker, count: number): IFoldState | undefined {
    const buffers = this._bufferService.buffers;
    const buffer = buffers.normal;
    if (buffers.active !== buffer) return undefined;
    const fold = buffer.addFold(marker, count);
    if (!fold) return undefined;
    fold.onDispose(() => this._onFoldsChanged.fire());
    this._onFoldsChanged.fire();
    return fold;
  }

  /**
   * Termpaper (patch 41): puts scrollback records back at the top of the normal buffer, the oldest
   * first, keeping the view on what it showed. Returns the rows put back: 0 while the alternate buffer
   * is active.
   */
  public prependScrollback(records: string[]): number {
    const buffers = this._bufferService.buffers;
    if (buffers.active !== buffers.normal) return 0;
    const count = buffers.normal.prependScrollback(records);
    if (count) this._onScrollbackPrepended.fire();
    return count;
  }

  /** Termpaper (patch 41): drops the rows put back from the scrollback store; returns how many. */
  public releaseScrollback(): number {
    const count = this._bufferService.buffers.normal.releaseScrollback();
    if (count) this._onScrollbackPrepended.fire();
    return count;
  }

  /** Termpaper (patch 41): the number of rows at the normal buffer's top put back from the store. */
  public get prependedScrollback(): number {
    return this._bufferService.buffers.normal.prepended;
  }

  // Termpaper canvas mode (RFC 9.8)
  /**
   * Termpaper canvas mode (RFC 9.8, l=r): every cell bound to one of `handles`,
   * in the normal and alternate buffers, scrollback included, becomes a blank
   * cell with default attributes. Returns the absolute normal-buffer lines that
   * had one, ascending, so their rows can be collapsed (RFC 8.1). A row left
   * entirely blank loses its wrapped flag, so it can collapse (spec 3.2 never
   * collapses a wrapped continuation). Handle 0 means unbound and never matches.
   */
  public eraseBound(handles: ReadonlySet<number>): number[] {
    const changed: number[] = [];
    if (handles.size === 0) return changed;
    const cell = new CellData();
    const { normal, alt } = this._bufferService.buffers;
    for (const buffer of [normal, alt]) {
      const blank = buffer.getNullCell(DEFAULT_ATTR_DATA);
      for (let y = 0; y < buffer.lines.length; y++) {
        const line = buffer.lines.get(y);
        if (!line) continue;
        let hit = false;
        for (let x = 0; x < line.length; x++) {
          if (!(line.getBg(x) & BgFlags.HAS_EXTENDED)) continue;
          line.loadCell(x, cell);
          const handle = cell.extended.texHandle;
          if (!handle || !handles.has(handle)) continue;
          line.setCell(x, blank);
          hit = true;
        }
        if (!hit) continue;
        if (line.isWrapped && this._isBlankLine(line, cell)) line.isWrapped = false;
        if (buffer === normal) changed.push(y);
      }
    }
    return changed;
  }

  /** Termpaper canvas mode (RFC 9.8): every cell is '' or ' ' with default attributes. */
  private _isBlankLine(line: IBufferLine, cell: CellData): boolean {
    for (let x = 0; x < line.length; x++) {
      line.loadCell(x, cell);
      const chars = cell.getChars();
      if ((chars !== '' && chars !== ' ') || !cell.isAttributeDefault()) return false;
    }
    return true;
  }

  // Termpaper (RFC 8.1)
  /**
   * Termpaper (RFC 8, l=r): normal-buffer lines `start` … `start + count − 1`
   * become blank, with default attributes, and lose their wrapped flag (so they
   * can collapse); the line after them keeps its own.
   */
  public eraseLines(start: number, count: number): void {
    const buffer = this._bufferService.buffers.normal;
    const blank = buffer.getNullCell(DEFAULT_ATTR_DATA);
    const end = Math.min(buffer.lines.length, start + count);
    for (let y = Math.max(0, start); y < end; y++) {
      const line = buffer.lines.get(y);
      if (!line) continue;
      line.fill(blank);
      line.isWrapped = false;
    }
  }

  public get cols(): number { return this._bufferService.cols; }
  public get rows(): number { return this._bufferService.rows; }
  public get buffers(): IBufferSet { return this._bufferService.buffers; }
  public get options(): Required<ITerminalOptions> { return this.optionsService.options; }
  public set options(options: ITerminalOptions) {
    for (const key in options) {
      this.optionsService.options[key] = options[key];
    }
  }

  constructor(
    options: Partial<ITerminalOptions>
  ) {
    super();

    // Setup and initialize services
    this._instantiationService = new InstantiationService();
    this.optionsService = this.register(new OptionsService(options));
    this._instantiationService.setService(IOptionsService, this.optionsService);
    this._bufferService = this.register(this._instantiationService.createInstance(BufferService));
    this._instantiationService.setService(IBufferService, this._bufferService);
    this._logService = this.register(this._instantiationService.createInstance(LogService));
    this._instantiationService.setService(ILogService, this._logService);
    this.coreService = this.register(this._instantiationService.createInstance(CoreService));
    this._instantiationService.setService(ICoreService, this.coreService);
    this.coreMouseService = this.register(this._instantiationService.createInstance(CoreMouseService));
    this._instantiationService.setService(ICoreMouseService, this.coreMouseService);
    this.unicodeService = this.register(this._instantiationService.createInstance(UnicodeService));
    this._instantiationService.setService(IUnicodeService, this.unicodeService);
    this._charsetService = this._instantiationService.createInstance(CharsetService);
    this._instantiationService.setService(ICharsetService, this._charsetService);
    this._oscLinkService = this._instantiationService.createInstance(OscLinkService);
    this._instantiationService.setService(IOscLinkService, this._oscLinkService);


    // Register input handler and handle/forward events
    this._inputHandler = this.register(new InputHandler(this._bufferService, this._charsetService, this.coreService, this._logService, this.optionsService, this._oscLinkService, this.coreMouseService, this.unicodeService));
    this.register(forwardEvent(this._inputHandler.onLineFeed, this._onLineFeed));
    this.register(this._inputHandler);

    // Setup listeners
    this.register(forwardEvent(this._bufferService.onResize, this._onResize));
    this.register(forwardEvent(this.coreService.onData, this._onData));
    this.register(forwardEvent(this.coreService.onBinary, this._onBinary));
    this.register(this.coreService.onRequestScrollToBottom(() => this.scrollToBottom()));
    this.register(this.coreService.onUserInput(() =>  this._writeBuffer.handleUserInput()));
    this.register(this.optionsService.onMultipleOptionChange(['windowsMode', 'windowsPty'], () => this._handleWindowsPtyOptionChange()));
    this.register(this._bufferService.onScroll(event => {
      this._onScroll.fire({ position: this._bufferService.buffer.ydisp, source: ScrollSource.TERMINAL });
      this._inputHandler.markRangeDirty(this._bufferService.buffer.scrollTop, this._bufferService.buffer.scrollBottom);
    }));
    this.register(this._inputHandler.onScroll(event => {
      this._onScroll.fire({ position: this._bufferService.buffer.ydisp, source: ScrollSource.TERMINAL });
      this._inputHandler.markRangeDirty(this._bufferService.buffer.scrollTop, this._bufferService.buffer.scrollBottom);
    }));

    // Setup WriteBuffer
    this._writeBuffer = this.register(new WriteBuffer((data, promiseResult) => this._inputHandler.parse(data, promiseResult)));
    this.register(forwardEvent(this._writeBuffer.onWriteParsed, this._onWriteParsed));
  }

  public write(data: string | Uint8Array, callback?: () => void): void {
    this._writeBuffer.write(data, callback);
  }

  /**
   * Write data to terminal synchonously.
   *
   * This method is unreliable with async parser handlers, thus should not
   * be used anymore. If you need blocking semantics on data input consider
   * `write` with a callback instead.
   *
   * @deprecated Unreliable, will be removed soon.
   */
  public writeSync(data: string | Uint8Array, maxSubsequentCalls?: number): void {
    if (this._logService.logLevel <= LogLevelEnum.WARN && !hasWriteSyncWarnHappened) {
      this._logService.warn('writeSync is unreliable and will be removed soon.');
      hasWriteSyncWarnHappened = true;
    }
    this._writeBuffer.writeSync(data, maxSubsequentCalls);
  }

  public input(data: string, wasUserInput: boolean = true): void {
    this.coreService.triggerDataEvent(data, wasUserInput);
  }

  public resize(x: number, y: number): void {
    if (isNaN(x) || isNaN(y)) {
      return;
    }

    x = Math.max(x, MINIMUM_COLS);
    y = Math.max(y, MINIMUM_ROWS);

    this._bufferService.resize(x, y);
  }

  /**
   * Scroll the terminal down 1 row, creating a blank line.
   * @param eraseAttr The attribute data to use the for blank line.
   * @param isWrapped Whether the new line is wrapped from the previous line.
   */
  public scroll(eraseAttr: IAttributeData, isWrapped: boolean = false): void {
    this._bufferService.scroll(eraseAttr, isWrapped);
  }

  /**
   * Scroll the display of the terminal
   * @param disp The number of lines to scroll down (negative scroll up).
   * @param suppressScrollEvent Don't emit the scroll event as scrollLines. This is used to avoid
   * unwanted events being handled by the viewport when the event was triggered from the viewport
   * originally.
   * @param source Which component the event came from.
   */
  public scrollLines(disp: number, suppressScrollEvent?: boolean, source?: ScrollSource): void {
    this._bufferService.scrollLines(disp, suppressScrollEvent, source);
  }

  public scrollPages(pageCount: number): void {
    this.scrollLines(pageCount * (this.rows - 1));
  }

  public scrollToTop(): void {
    const buffer = this._bufferService.buffer;
    this.scrollLines(-buffer.displayRow(buffer.ydisp));  // Termpaper (patch 40): in display rows
  }

  public scrollToBottom(): void {
    const buffer = this._bufferService.buffer;
    this.scrollLines(buffer.displayRow(buffer.ybase) - buffer.displayRow(buffer.ydisp));
  }

  public scrollToLine(line: number): void {
    const buffer = this._bufferService.buffer;
    const scrollAmount = buffer.displayRow(line) - buffer.displayRow(buffer.ydisp);
    if (scrollAmount !== 0) {
      this.scrollLines(scrollAmount);
    }
  }

  /** Add handler for ESC escape sequence. See xterm.d.ts for details. */
  public registerEscHandler(id: IFunctionIdentifier, callback: () => boolean | Promise<boolean>): IDisposable {
    return this._inputHandler.registerEscHandler(id, callback);
  }

  /** Add handler for DCS escape sequence. See xterm.d.ts for details. */
  public registerDcsHandler(id: IFunctionIdentifier, callback: (data: string, param: IParams) => boolean | Promise<boolean>): IDisposable {
    return this._inputHandler.registerDcsHandler(id, callback);
  }

  /** Add handler for CSI escape sequence. See xterm.d.ts for details. */
  public registerCsiHandler(id: IFunctionIdentifier, callback: (params: IParams) => boolean | Promise<boolean>): IDisposable {
    return this._inputHandler.registerCsiHandler(id, callback);
  }

  /** Add handler for OSC escape sequence. See xterm.d.ts for details. */
  public registerOscHandler(ident: number, callback: (data: string) => boolean | Promise<boolean>): IDisposable {
    return this._inputHandler.registerOscHandler(ident, callback);
  }

  protected _setup(): void {
    this._handleWindowsPtyOptionChange();
  }

  public reset(): void {
    this._inputHandler.reset();
    this._bufferService.reset();
    this._charsetService.reset();
    this.coreService.reset();
    this.coreMouseService.reset();
  }


  private _handleWindowsPtyOptionChange(): void {
    let value = false;
    const windowsPty = this.optionsService.rawOptions.windowsPty;
    if (windowsPty && windowsPty.buildNumber !== undefined && windowsPty.buildNumber !== undefined) {
      value = !!(windowsPty.backend === 'conpty' && windowsPty.buildNumber < 21376);
    } else if (this.optionsService.rawOptions.windowsMode) {
      value = true;
    }
    if (value) {
      this._enableWindowsWrappingHeuristics();
    } else {
      this._windowsWrappingHeuristics.clear();
    }
  }

  protected _enableWindowsWrappingHeuristics(): void {
    if (!this._windowsWrappingHeuristics.value) {
      const disposables: IDisposable[] = [];
      disposables.push(this.onLineFeed(updateWindowsModeWrappedState.bind(null, this._bufferService)));
      disposables.push(this.registerCsiHandler({ final: 'H' }, () => {
        updateWindowsModeWrappedState(this._bufferService);
        return false;
      }));
      this._windowsWrappingHeuristics.value = toDisposable(() => {
        for (const d of disposables) {
          d.dispose();
        }
      });
    }
  }
}
