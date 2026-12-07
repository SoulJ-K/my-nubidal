import { taskDate } from '../shared/task';

const minute = 60_000;
export const MORNING = Object.freeze({ warmup: 5 * minute, idleLimit: 120, quietSeconds: 5,
  duration: 8_000, rest: 4 * 24 * 60 * minute, retry: minute });

/** A reserved day may have no answer when the gesture was interrupted. */
export interface MorningHistory {
  readonly shownOn: string;
  readonly passes: 0 | 1 | 2;
  readonly restUntil: number | null;
}
export interface GuidanceFrame {
  now: number;
  elapsed: number;
  idleSeconds: number;
  screenAvailable: boolean;
  calm: boolean;
  pressed: boolean;
}
export interface MorningSource {
  settings(): { on: boolean } | null;
  history(): MorningHistory | undefined;
  eligible(now: number): boolean;
  save(history: MorningHistory): void;
  gesture(token: number | null): void;
  reportFailure(): void;
}

/** Uses the existing life tick. Wall time is for local dates, elapsed time for waits and gestures. */
export class MorningGuidance {
  private firstUse: { day: string; elapsed: number } | undefined;
  private readyAt: number;
  private nextCheck = 0;
  private token = 0;
  private offer?: { token: number; day: string; until: number; painted: boolean };

  constructor(private readonly source: MorningSource, launchedAt: number) {
    this.readyAt = launchedAt + MORNING.warmup;
  }

  get offering(): boolean { return this.offer !== undefined; }

  wake(elapsed: number): void {
    this.readyAt = elapsed + MORNING.warmup;
    this.interrupt();
  }
  interrupt(): void {
    if (!this.offer) return;
    this.offer = undefined;
    this.source.gesture(null);
  }
  painted(token: number): void {
    if (this.offer?.token === token) this.offer.painted = true;
  }
  /** Returns an acknowledgment to use only after the existing Today list is rendered. */
  take(now: number): (() => void) | undefined {
    const offer = this.offer;
    if (!offer) return;
    this.interrupt();
    if (!offer.painted || offer.day !== taskDate(now) || !this.source.settings()?.on) return;
    return () => {
      const history = this.source.history();
      if (history?.shownOn === offer.day && history.passes !== 0) {
        this.save({ shownOn: offer.day, passes: 0, restUntil: null });
      }
    };
  }

  step(frame: GuidanceFrame): void {
    const { now, elapsed, idleSeconds, screenAvailable, calm, pressed } = frame;
    const day = taskDate(now);
    const date = new Date(now);
    const hour = date.getHours();
    if (hour < 7 || hour >= 23 || !screenAvailable || idleSeconds >= MORNING.idleLimit) {
      this.interrupt();
      return;
    }
    const seven = date.setHours(7, 0, 0, 0);
    if (this.firstUse?.day !== day && now - idleSeconds * 1000 >= seven) {
      this.firstUse = { day, elapsed: elapsed - idleSeconds * 1000 };
    }
    if (!this.source.settings()?.on || !calm) { this.interrupt(); return; }
    const history = this.source.history();
    if (this.offer) {
      const { day: offeredOn, until, painted } = this.offer;
      if (offeredOn !== day || elapsed >= until) {
        this.interrupt();
        if (offeredOn === day && painted && !pressed) {
          const passes = history?.passes ? 2 : 1;
          this.save({ shownOn: day, passes, restUntil: passes === 2 ? now + MORNING.rest : null });
        }
      }
      return;
    }
    if (pressed || idleSeconds < MORNING.quietSeconds || elapsed < this.readyAt ||
        this.firstUse?.day !== day || elapsed < this.firstUse.elapsed + MORNING.warmup ||
        elapsed < this.nextCheck || (history && (history.shownOn >= day || now < (history.restUntil ?? 0)))) return;
    this.nextCheck = elapsed + MORNING.retry;
    try {
      if (!this.source.eligible(now)) return;
      if (!this.save({ shownOn: day, passes: history?.passes ?? 0, restUntil: history?.restUntil ?? null })) return;
      this.offer = { token: ++this.token, day, until: elapsed + MORNING.duration, painted: false };
      this.source.gesture(this.token);
    } catch { this.interrupt(); this.source.reportFailure(); }
  }

  private save(history: MorningHistory): boolean {
    try { this.source.save(history); return true; }
    catch { this.source.reportFailure(); return false; }
  }
}
