import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';

/** src-tauri/src/audio.rs AudioState. */
export interface AudioState {
  muted: boolean;
  playingAudio: boolean;
}

export type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
export type Listen = <T>(
  event: string,
  handler: (event: { payload: T }) => void,
  options: { target: { kind: 'WebviewWindow'; label: string } },
) => Promise<() => void>;

const STARTED = 'termpaper-window-audio-started';

function sessionStore(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * This window's audio (spec 4.4). Every tab and pane of a window shares one
 * webview, so mute is per window. WebView2 fires no event when mute changes,
 * so Termpaper keeps the state itself and reads it back from the webview when
 * the window starts; whether the document plays audio comes from the webview's
 * IsDocumentPlayingAudioChanged, as the 'window-audio' event, heard for this
 * window only: listen's default target (Any) would also take every other
 * window's event.
 */
export class WindowAudio {
  state: AudioState = { muted: false, playingAudio: false };
  /** True once start has read the webview's state back; until then `state` is a placeholder. */
  ready = false;
  private readonly listeners = new Set<(state: AudioState) => void>();

  constructor(
    private readonly call: Invoke = invoke as Invoke,
    private readonly on: Listen = listen as unknown as Listen,
    private readonly session: Pick<Storage, 'getItem' | 'setItem'> | null = sessionStore(),
    private readonly label: () => string = () => getCurrentWebviewWindow().label,
  ) {}

  /** A new window takes the setting; a reloaded one keeps its webview's mute. */
  async start(startMuted: boolean): Promise<void> {
    await this.on<AudioState>('window-audio', (event) => this.set(event.payload), {
      target: { kind: 'WebviewWindow', label: this.label() },
    });
    let state = await this.call<AudioState>('watch_window_audio');
    if (this.firstStart()) state = await this.call<AudioState>('set_window_muted', { muted: startMuted });
    this.ready = true;
    this.set(state);
  }

  async setMuted(muted: boolean): Promise<void> {
    this.set(await this.call<AudioState>('set_window_muted', { muted }));
  }

  onChange(listener: (state: AudioState) => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  private set(state: AudioState): void {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }

  /** True once per window: sessionStorage outlives a reload of the page, not the window. */
  private firstStart(): boolean {
    try {
      if (this.session?.getItem(STARTED)) return false;
      this.session?.setItem(STARTED, '1');
    } catch {
      // No storage: every start counts as a new window.
    }
    return true;
  }
}

let instance: WindowAudio | null = null;

/** This window's audio. */
export function getWindowAudio(): WindowAudio {
  return (instance ??= new WindowAudio());
}
