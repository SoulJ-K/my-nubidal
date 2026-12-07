/**
 * Decides whether a periodic refresh can be skipped because nothing the windows, tray or baby show can differ
 * from the last full refresh: the same stored revision and window/stage inputs (key), no counting timer, no
 * time-based change due yet. A full pass still runs at least every `maxIdleMs` on the monotonic clock, so a
 * wall-clock jump cannot stall it. Pure: the app supplies the key and both clocks.
 */
export class RefreshGate {
  private key?: string;
  private wallAt = 0;
  private monoBy = 0;
  constructor(private maxIdleMs = 60_000) {}
  canSkip(counting: boolean, wall: number, mono: number, key: () => string | undefined): boolean {
    if (counting || this.key === undefined || wall >= this.wallAt || mono >= this.monoBy) return false;
    return key() === this.key;
  }
  /** Record a completed full refresh; `nextChangeAt` is the earliest wall time a time-based change is due. */
  shown(key: string | undefined, nextChangeAt: number, mono: number): void {
    this.key = key; this.wallAt = nextChangeAt; this.monoBy = mono + this.maxIdleMs;
  }
  reset(): void { this.key = undefined; }
}
