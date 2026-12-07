const minute = 60_000;
const maxMinutes = 24 * 60;
const quietEnding = /^(\d{1,4})(분|시간)(?:동안)?(?:만)?(?:좀)?조용히(?:해|해줘|해줘요|해주세요|해줄래|해줄래요)?$/;

export type QuietCommand = { kind: 'start'; minutes: number } | { kind: 'end' };

export function parseQuietCommand(input: unknown): QuietCommand | null {
  if (typeof input !== 'string' || input.length > 60) return null;
  const text = input.trim().replace(/[.!?。？]+$/, '').replace(/\s/g, '');
  if (/^이제(?:는)?괜찮(?:아|아요|습니다)$/.test(text)) return { kind: 'end' };
  const match = quietEnding.exec(text);
  if (!match) return null;
  return { kind: 'start', minutes: Number(match[1]) * (match[2] === '시간' ? 60 : 1) };
}

export interface QuietCheckpoint { until: number; remaining: number }
interface QuietStore {
  readQuiet(): QuietCheckpoint | null;
  saveQuiet(checkpoint: QuietCheckpoint | null, muteThrough?: number): void;
}
const endLabel = (at: number) => new Date(at).toLocaleString('ko-KR', {
  month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
});

/** Elapsed time while running. A wall-clock checkpoint makes the remaining duration recoverable across launches. */
export class QuietMode {
  private deadline: number | null = null;
  private cooldown = -Infinity;
  private savedUntil = 0;
  private sleepOffset = 0;
  private suspended?: { wall: number; elapsed: number };
  private store?: QuietStore;

  constructor(private readonly wall: () => number = Date.now, private readonly monotonic: () => number = () => performance.now()) {}

  restore(store: QuietStore): void {
    this.store = store;
    const saved = store.readQuiet();
    if (!saved) return;
    const remaining = Math.min(saved.remaining, saved.until - this.wall());
    this.deadline = this.elapsed() + remaining;
    this.savedUntil = saved.until;
    this.checkpoint();
  }

  private elapsed(): number { return this.monotonic() + this.sleepOffset; }

  get active(): boolean { return this.deadline !== null && this.elapsed() < this.deadline; }
  get blocksOffers(): boolean {
    return this.elapsed() < (this.deadline === null ? this.cooldown : this.deadline + minute);
  }

  suppressesDueCue(dueAt: number): boolean {
    if (this.deadline === null) return false;
    const remaining = Math.ceil(this.deadline - this.elapsed());
    return remaining > 0 || dueAt < this.wall() + remaining;
  }

  suspend(): void {
    this.suspended ??= { wall: this.wall(), elapsed: this.elapsed() };
  }

  resume(): void {
    if (!this.suspended) return;
    const before = this.suspended;
    this.suspended = undefined;
    // Count sleep once when this platform's monotonic clock paused during sleep.
    this.sleepOffset += Math.max(0, this.wall() - before.wall - (this.elapsed() - before.elapsed));
  }

  /** Called from the existing tick. Write only on expiry or a material wall-clock correction. */
  checkpoint(force = false): void {
    if (this.deadline === null) return;
    const remaining = Math.ceil(this.deadline - this.elapsed());
    const until = this.wall() + remaining;
    if (remaining <= 0) {
      // An automatic expiry admits a newly due round at the exact boundary.
      this.store?.saveQuiet(null, until - 1);
      this.cooldown = this.deadline + minute;
      this.deadline = null;
    } else if (force || Math.abs(until - this.savedUntil) >= 1_000) {
      this.store?.saveQuiet({ until, remaining });
      this.savedUntil = until;
    }
  }

  apply(command: QuietCommand): { ok: boolean; message: string } {
    this.checkpoint();
    const now = this.wall();
    if (command.kind === 'end') {
      if (!this.active) return { ok: true, message: '지금은 조용히 모드가 꺼져 있어요.' };
      this.store?.saveQuiet(null, now);
      this.cooldown = this.elapsed() + minute;
      this.deadline = null;
      return { ok: true, message: `알겠어요. ${endLabel(now)}에 조용히 모드를 끝냈어요.` };
    }
    const { minutes } = command;
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > maxMinutes) {
      return { ok: false, message: '1분부터 24시간까지 정할 수 있어요. 예를 들어 「30분 동안 조용히 해 줘」라고 말해 주세요.' };
    }
    const remaining = minutes * minute;
    const deadline = this.elapsed() + remaining;
    const until = now + remaining;
    this.store?.saveQuiet({ until, remaining }, now);
    this.deadline = deadline;
    this.savedUntil = until;
    const duration = minutes % 60 === 0 ? `${minutes / 60}시간` : `${minutes}분`;
    return { ok: true, message: `${duration} 동안 조용히 있을게요. 종료 예정은 ${endLabel(until)}이에요. 알람과 타이머는 제때 알려드릴게요.` };
  }
}
