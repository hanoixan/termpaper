/**
 * A token bucket (RFC 3.8, `x` rate): it refills at `rate` tokens a second up
 * to `capacity`. Taking more than it holds goes into debt, and the caller
 * waits until the debt is paid: so a program sending faster than the rate is
 * slowed to it, and nothing is dropped.
 */
export class TokenBucket {
  private tokens: number;
  private at: number;

  constructor(private readonly rate: number, private readonly capacity: number, now: number) {
    this.tokens = capacity;
    this.at = now;
  }

  /** Take `n` tokens at `now`: the milliseconds to wait before going on (0 when the bucket held them). */
  take(n: number, now: number): number {
    this.tokens = Math.min(this.capacity, this.tokens + (Math.max(0, now - this.at) * this.rate) / 1000);
    this.at = Math.max(this.at, now);
    this.tokens -= n;
    return this.tokens >= 0 ? 0 : Math.ceil((-this.tokens * 1000) / this.rate);
  }
}
