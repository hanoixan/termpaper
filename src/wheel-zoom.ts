/**
 * Ctrl+wheel zoom by the distance turned, not by the events: a point per notch, as one font size key
 * (keys/font-keys.ts). A notch is not always one wheel event. A wheel with high-resolution or smooth scrolling
 * (a free-spinning wheel's driver, a mouse utility's smooth scrolling), and a touchpad with its momentum, send
 * many small turns, each of which used to be a point: one notch grew the font by 20 points and more, over the
 * seconds the turns went on (the owner's hand check, 2026-11-22).
 *
 * So the turns are summed in pixels (a line is LINE_PX, a page the pane's height) and every NOTCH_PX is a point,
 * the rest kept for the next. A turn of DISCRETE_PX or more by itself is a wheel's notch whatever its size (Chromium
 * gives 100 px, other engines less): a point of its own, as before. The sum starts again after a pause of
 * GESTURE_GAP_MS (the gesture's end, as wheel-gesture.ts) or a turn the other way, and at most one point is taken
 * every MIN_STEP_MS, with no more than a notch kept waiting, so a momentum's tail cannot run on. A notch kept
 * waiting so is taken once the time has passed (`waiting`, `flush`), unless the gesture has ended or turned.
 */

/** Chromium's pixels for one notch of a mouse wheel. */
const NOTCH_PX = 100;
/** A turn this big is a notch by itself (smooth scrolling's pieces are smaller). */
const DISCRETE_PX = 40;
/** A line, for a turn given in lines (deltaMode 1). */
const LINE_PX = 40;
/** Turns closer together than this are one gesture. */
const GESTURE_GAP_MS = 300;
/** At most one point this often. */
const MIN_STEP_MS = 50;

/** A wheel turn, as the DOM gives it. */
interface Turn {
  deltaY: number;
  deltaMode: number;
  timeStamp: number;
}

/** One pane's Ctrl+wheel: each turn's points (+1 bigger, -1 smaller, 0 none). */
export class WheelZoom {
  private sum = 0;
  private lastAt = -Infinity;
  private lastStepAt = -Infinity;
  private sign = 0;

  /** The points `turn` makes, over a pane `pageHeight` px high (for a turn in pages). */
  turn(turn: Turn, pageHeight: number): -1 | 0 | 1 {
    const px = turn.deltaY * (turn.deltaMode === 1 ? LINE_PX : turn.deltaMode === 2 ? Math.max(pageHeight, NOTCH_PX) : 1);
    const sign = Math.sign(px);
    if (sign === 0) return 0;
    const at = turn.timeStamp;
    // A new gesture: after a pause, or the other way.
    if (!(at - this.lastAt <= GESTURE_GAP_MS && at >= this.lastAt) || sign !== this.sign) this.sum = 0;
    this.lastAt = at;
    this.sign = sign;
    // A notch by itself counts a whole notch, and only one (a page's turn is one too).
    if (Math.abs(px) >= DISCRETE_PX) this.sum = sign * Math.max(Math.abs(this.sum), NOTCH_PX);
    else this.sum += px;
    if (Math.abs(this.sum) < NOTCH_PX) return 0;
    if (at - this.lastStepAt < MIN_STEP_MS && at >= this.lastStepAt) {
      // Too soon: no more than a notch waits for the next turn.
      this.sum = sign * Math.min(Math.abs(this.sum), NOTCH_PX);
      return 0;
    }
    return this.step(at);
  }

  /** How long until a notch kept waiting by the rate may be taken (`flush`), or null if none waits. */
  waiting(now: number): number | null {
    if (Math.abs(this.sum) < NOTCH_PX) return null;
    return Math.max(0, this.lastStepAt + MIN_STEP_MS - now);
  }

  /** The notch kept waiting, taken at `now` if its time has come and its gesture is still on: its points. */
  flush(now: number): -1 | 0 | 1 {
    if (Math.abs(this.sum) < NOTCH_PX || now - this.lastStepAt < MIN_STEP_MS) return 0;
    if (now - this.lastAt > GESTURE_GAP_MS) {
      this.sum = 0;
      return 0;
    }
    return this.step(now);
  }

  private step(at: number): -1 | 1 {
    const sign = Math.sign(this.sum);
    this.lastStepAt = at;
    this.sum -= sign * NOTCH_PX;
    // Up (a negative deltaY) is bigger.
    return sign < 0 ? 1 : -1;
  }
}

/**
 * The turns of one Ctrl+wheel gesture, for the log (Settings' Detailed log): what a notch sends on this machine.
 * `line` is the gesture's summary once it has ended, at most MAX_LOGGED turns of it.
 */
export class WheelLog {
  private turns: string[] = [];
  private count = 0;
  private sum = 0;
  private points = 0;
  private startAt = 0;
  private mode = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly line: (text: string) => void) {}

  note(turn: Turn, points: number): void {
    if (this.count === 0) {
      this.startAt = turn.timeStamp;
      this.mode = turn.deltaMode;
    }
    this.count++;
    this.sum += turn.deltaY;
    this.points += points;
    if (this.turns.length < MAX_LOGGED) this.turns.push(`${round(turn.deltaY)}@${Math.round(turn.timeStamp - this.startAt)}`);
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.end(), GESTURE_GAP_MS);
  }

  /** Points the gesture made after its turns (a notch the rate held back). */
  held(points: number): void {
    if (this.count) this.points += points;
  }

  private end(): void {
    this.timer = null;
    const more = this.count > this.turns.length ? ` +${this.count - this.turns.length} more` : '';
    this.line(`Ctrl+wheel gesture: ${this.count} turn(s), deltaMode ${this.mode}, deltaY sum ${round(this.sum)}, ${this.points} point(s); deltaY@ms: ${this.turns.join(' ')}${more}`);
    this.turns = [];
    this.count = 0;
    this.sum = 0;
    this.points = 0;
  }
}

/** Turns logged a gesture: enough to see a notch's pieces. */
const MAX_LOGGED = 40;

const round = (n: number) => Math.round(n * 100) / 100;
