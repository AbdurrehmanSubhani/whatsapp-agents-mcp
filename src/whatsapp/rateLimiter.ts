/**
 * Rolling-window limiter matching the platform's "N requests per rolling 60-second
 * window, per agent, per method" rule. `acquire()` waits for a free slot instead of
 * failing, so callers stay under the limit rather than collecting 429s.
 */
export class RollingWindowLimiter {
  private readonly stamps: number[] = [];
  private blockedUntil = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    readonly limit: number,
    readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  /** Resolves once a request may be made; slots are granted in FIFO order. */
  acquire(signal?: AbortSignal): Promise<void> {
    const next = this.chain.then(() => this.take(signal));
    this.chain = next.catch(() => {});
    return next;
  }

  /** Called after a 429 so subsequent callers back off together. */
  penalize(ms: number): void {
    this.blockedUntil = Math.max(this.blockedUntil, this.now() + ms);
  }

  private async take(signal?: AbortSignal): Promise<void> {
    for (;;) {
      signal?.throwIfAborted();
      const t = this.now();
      while (this.stamps.length && t - this.stamps[0]! >= this.windowMs) this.stamps.shift();
      const waitBlocked = this.blockedUntil - t;
      const waitWindow = this.stamps.length >= this.limit ? this.stamps[0]! + this.windowMs - t : 0;
      const wait = Math.max(waitBlocked, waitWindow);
      if (wait <= 0) {
        this.stamps.push(t);
        return;
      }
      await abortable(this.sleep(wait), signal);
    }
  }
}

/** Reject as soon as `signal` aborts, so shutdown never waits out a rate-limit window. */
function abortable(p: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return p;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

/** Serializes async work (e.g. sends to one recipient must not be concurrent). */
export class Mutex {
  private tail: Promise<void> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }
}
