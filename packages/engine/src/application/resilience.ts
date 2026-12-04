/** Thrown instead of calling a provider that keeps failing. */
export class CircuitOpenError extends Error {
  constructor(name: string) {
    super(`${name} is temporarily unavailable`);
    this.name = "CircuitOpenError";
  }
}

/** Stops repeated calls to a failing provider, then admits one trial call. */
export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | null = null;
  private trialRunning = false;

  constructor(
    private readonly name: string,
    private readonly options: { failureThreshold: number; resetAfterMs: number } = { failureThreshold: 3, resetAfterMs: 30_000 },
    private readonly now: () => number = Date.now,
  ) {}

  get state(): "closed" | "open" | "half-open" {
    if (this.openedAt === null) return "closed";
    return this.now() - this.openedAt >= this.options.resetAfterMs ? "half-open" : "open";
  }

  async execute<T>(call: () => Promise<T>): Promise<T> {
    const state = this.state;
    if (state === "open" || (state === "half-open" && this.trialRunning)) throw new CircuitOpenError(this.name);
    if (state === "half-open") this.trialRunning = true;
    try {
      const result = await call();
      this.failures = 0;
      this.openedAt = null;
      return result;
    } catch (error) {
      this.failures += 1;
      if (state === "half-open" || this.failures >= this.options.failureThreshold) this.openedAt = this.now();
      throw error;
    } finally {
      if (state === "half-open") this.trialRunning = false;
    }
  }
}

/** Thrown when a provider already has as many calls running and waiting as allowed. */
export class BulkheadFullError extends Error {
  constructor(name: string) {
    super(`${name} is busy`);
    this.name = "BulkheadFullError";
  }
}

/** Bounds concurrent provider calls and the time extra calls may wait. */
export class Bulkhead {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    private readonly name: string,
    private readonly options: { maxConcurrent: number; maxQueue: number; queueTimeoutMs: number } = { maxConcurrent: 8, maxQueue: 32, queueTimeoutMs: 2_000 },
  ) {}

  async run<T>(call: () => Promise<T>): Promise<T> {
    if (this.running >= this.options.maxConcurrent) await this.wait();
    this.running += 1;
    try {
      return await call();
    } finally {
      this.running -= 1;
      this.waiting.shift()?.();
    }
  }

  private wait(): Promise<void> {
    if (this.waiting.length >= this.options.maxQueue) return Promise.reject(new BulkheadFullError(this.name));
    return new Promise((resolve, reject) => {
      const turn = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        const index = this.waiting.indexOf(turn);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(new BulkheadFullError(this.name));
      }, this.options.queueTimeoutMs);
      this.waiting.push(turn);
    });
  }
}
