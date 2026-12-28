/**
 * Termpaper (patch 40): folded rows. A fold hides `count` rows of the normal
 * buffer's scrollback, from its marker's line, from the display; the rows stay
 * in the buffer. It disposes itself when its marker does, or when a line is
 * inserted into or deleted from its rows.
 */

import { EventEmitter } from 'common/EventEmitter';
import { disposeArray } from 'common/Lifecycle';
import { IDisposable, IMarker } from 'common/Types';

export class Fold implements IDisposable {
  public isDisposed: boolean = false;
  private readonly _disposables: IDisposable[] = [];
  private readonly _onDispose = new EventEmitter<void>();
  public readonly onDispose = this._onDispose.event;

  constructor(
    public readonly marker: IMarker,
    public readonly count: number
  ) {
    this._disposables.push(this._onDispose);
  }

  /** The first folded row, or -1 once disposed. */
  public get start(): number { return this.isDisposed ? -1 : this.marker.line; }
  /** One past the last folded row. */
  public get end(): number { return this.start + this.count; }

  public register<T extends IDisposable>(disposable: T): T {
    this._disposables.push(disposable);
    return disposable;
  }

  public dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this._onDispose.fire();
    disposeArray(this._disposables);
    this._disposables.length = 0;
  }
}
