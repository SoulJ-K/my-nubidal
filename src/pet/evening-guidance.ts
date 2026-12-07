import { taskDate } from '../shared/task';
import { afterEveningSlot, type EveningSlot } from './growth';
import { MORNING, type GuidanceFrame } from './morning-guidance';

export function eveningSlot(now: number): EveningSlot | undefined {
  const local = new Date(now);
  const hour = local.getHours();
  if (hour === 19 || hour === 20 || hour === 21 || (hour === 22 && local.getMinutes() === 0)) {
    return { day: taskDate(now), hour };
  }
}

export type EveningDelivery = 'painted' | 'not-sent';

export interface EveningSource {
  enabled(): boolean;
  lastSlot(): EveningSlot | undefined;
  eligible(now: number): boolean;
  reserve(slot: EveningSlot): boolean;
  settle(slot: EveningSlot, delivery: EveningDelivery): void;
  /** False means the renderer was never sent this gesture. A throw leaves delivery uncertain. */
  gesture(token: number | null): boolean;
  reportFailure(): void;
}

/** Checks only the current local hour from the existing life tick. */
export class EveningGuidance {
  private nextCheck?: { slot: EveningSlot; at: number };
  private readyAt = 0;
  // This shares the existing renderer gesture; morning uses positive tokens.
  private sequence = 0;
  private offer?: { slot: EveningSlot; until: number; token: number; painted: boolean };

  constructor(private readonly source: EveningSource) {}

  get offering(): boolean { return this.offer !== undefined; }

  wake(elapsed: number): void {
    this.readyAt = elapsed + MORNING.warmup;
    this.interrupt();
  }

  interrupt(): void {
    if (!this.offer) return;
    this.offer = undefined;
    try { this.source.gesture(null); }
    catch { this.source.reportFailure(); }
  }

  painted(token: number): void {
    const offer = this.offer;
    if (!offer || offer.token !== token || offer.painted) return;
    offer.painted = true;
    try { this.source.settle(offer.slot, 'painted'); }
    catch { this.source.reportFailure(); }
  }

  take(now: number, elapsed: number): boolean {
    const offer = this.offer;
    if (!offer) return false;
    this.interrupt();
    if (!offer.painted || elapsed >= offer.until || !this.source.enabled() || !this.inSlot(offer.slot, now)) return false;
    try { return this.source.eligible(now); }
    catch { this.source.reportFailure(); return false; }
  }

  step({ now, elapsed, idleSeconds, screenAvailable, calm, pressed }: GuidanceFrame, snoozeGestureUntil = 0): void {
    if (!screenAvailable || !calm || !this.source.enabled() || idleSeconds >= MORNING.idleLimit) {
      this.interrupt();
      return;
    }
    if (this.offer) {
      if (elapsed >= this.offer.until || !this.inSlot(this.offer.slot, now)) this.interrupt();
      return;
    }
    // A direct snooze cue goes first without reserving the checklist slot.
    if (elapsed < snoozeGestureUntil) return;
    const slot = eveningSlot(now);
    if (!slot || pressed || idleSeconds < MORNING.quietSeconds || elapsed < this.readyAt ||
        !afterEveningSlot(slot, this.source.lastSlot())) return;
    if (this.nextCheck && this.inSlot(this.nextCheck.slot, now) && elapsed < this.nextCheck.at) return;
    this.nextCheck = { slot, at: elapsed + MORNING.retry };
    try {
      if (!this.source.eligible(now) || !this.source.reserve(slot)) return;
      this.offer = { slot, until: elapsed + MORNING.duration, token: --this.sequence, painted: false };
      if (!this.source.gesture(this.offer.token)) {
        this.offer = undefined;
        this.source.settle(slot, 'not-sent');
        // The final offer may only start during 22:00, so allow a retry on a later life tick.
        this.nextCheck = undefined;
      }
    } catch {
      this.interrupt();
      this.source.reportFailure();
    }
  }

  private inSlot(slot: EveningSlot, now: number): boolean {
    return slot.hour === new Date(now).getHours() && slot.day === taskDate(now);
  }
}
