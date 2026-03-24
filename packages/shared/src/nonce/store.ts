const DEFAULT_TTL_MS = 60_000;

export class NonceStore {
  private used = new Map<string, number>();
  private ttlMs: number;
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;

  constructor(ttlMs: number = DEFAULT_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  start(): void {
    if (this.cleanupInterval) return;
    this.cleanupInterval = setInterval(() => this.cleanup(), this.ttlMs);
    this.cleanupInterval.unref();
  }

  stop(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
  }

  hasBeenUsed(nonce: string): boolean {
    return this.used.has(nonce);
  }

  markUsed(nonce: string): void {
    this.used.set(nonce, Date.now());
  }

  private cleanup(): void {
    const cutoff = Date.now() - this.ttlMs;
    for (const [nonce, timestamp] of this.used) {
      if (timestamp < cutoff) {
        this.used.delete(nonce);
      }
    }
  }

  get size(): number {
    return this.used.size;
  }

  clear(): void {
    this.used.clear();
  }
}
