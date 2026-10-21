/**
 * A pane's input. Each write is queued in Rust and written to the shell on
 * the session's own thread, so a big paste never holds up the window or
 * other panes. If the pane's input is still draining a second after a write
 * (a big paste, a program not reading), a strip over the bottom of the pane
 * shows how far it has got, and Esc drops the rest.
 */
import { invoke } from '@tauri-apps/api/core';

/** How long input may take to drain before the pane shows its progress. */
export const PROGRESS_AFTER_MS = 1000;
/** How often the progress is read while it shows. */
export const PROGRESS_POLL_MS = 200;

/** How far a session's input has got, in bytes since it started (Rust `input::Progress`). */
export interface Progress {
  accepted: number;
  done: number;
}

/**
 * Queue `data` for a session's child: the raw bytes, the session in a header.
 * Resolves to how much input the session has accepted, this included.
 */
export function sendInput(sessionId: string, data: Uint8Array): Promise<number> {
  return invoke<number>('write_to_pty', data, { headers: { 'session-id': sessionId } });
}

export interface InputBackend {
  progress(): Promise<Progress>;
  /** Drop what is not yet written. */
  cancel(): Promise<unknown>;
}

/** The Rust side of a session's input. */
export function sessionInput(sessionId: string): InputBackend {
  return {
    progress: () => invoke<Progress>('pty_input_progress', { sessionId }),
    cancel: () => invoke<number>('cancel_pty_input', { sessionId }),
  };
}

/** `n` bytes, for the strip. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** The progress strip of one pane, and the timing of when it shows. */
export class InputProgress {
  /** `accepted` after the latest write. */
  private end = 0;
  /** Where the input now draining began (`accepted` before its first write); null when none is. */
  private start: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private strip: HTMLElement | null = null;
  private disposed = false;

  constructor(private container: HTMLElement, private backend: InputBackend) {}

  /** Shown: Esc drops the rest of the input. */
  get visible(): boolean {
    return this.strip !== null;
  }

  /** A write of `length` bytes was accepted, `accepted` bytes in all so far. */
  wrote(accepted: number, length: number): void {
    if (this.disposed) return;
    this.start ??= accepted - length;
    this.end = Math.max(this.end, accepted);
    if (this.timer === null && !this.visible) this.timer = setTimeout(() => void this.check(), PROGRESS_AFTER_MS);
  }

  private async check(): Promise<void> {
    this.timer = null;
    let p: Progress;
    try {
      p = await this.backend.progress();
    } catch {
      this.finish(); // the session has gone
      return;
    }
    if (this.disposed) return;
    if (p.done >= this.end) {
      this.finish();
      return;
    }
    this.show(p);
    this.timer = setTimeout(() => void this.check(), PROGRESS_POLL_MS);
  }

  private show(p: Progress): void {
    if (!this.strip) {
      this.strip = document.createElement('div');
      this.strip.className = 'input-progress';
      Object.assign(this.strip.style, {
        position: 'absolute',
        left: '0',
        right: '0',
        bottom: '0',
        zIndex: '30',
        padding: '4px 8px',
        background: '#313244',
        color: '#cdd6f4',
        font: '12px system-ui, sans-serif',
      } satisfies Partial<CSSStyleDeclaration>);
      this.container.appendChild(this.strip);
    }
    const start = this.start ?? 0;
    const done = Math.max(0, p.done - start);
    const total = Math.max(done, this.end - start);
    this.strip.textContent = `Sending input: ${formatBytes(done)} of ${formatBytes(total)}. Esc stops the rest.`;
  }

  /** Esc while the strip shows: what is not yet written is dropped. */
  cancel(): void {
    this.backend.cancel().catch((e) => console.warn('[INPUT] cancel failed:', e));
    this.finish();
  }

  /** For the pane's keydown, in capture: true if it was Esc for the strip (then nothing else gets it). */
  handleKey(e: KeyboardEvent): boolean {
    if (!this.visible || e.key !== 'Escape' || e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return false;
    e.preventDefault();
    e.stopPropagation();
    this.cancel();
    return true;
  }

  private finish(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.start = null;
    this.strip?.remove();
    this.strip = null;
  }

  dispose(): void {
    this.finish();
    this.disposed = true;
  }
}
