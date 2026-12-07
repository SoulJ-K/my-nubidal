export const WIFI_GUIDANCE = { offlineMs: 30_000, handoffMs: 1_500, visibleMs: 4_000 } as const;

export interface WifiPaths {
  readonly wifiLink: boolean | null;
  readonly wifi: boolean | null;
  readonly other: boolean | null;
}

interface WifiGuidanceEffects {
  after(ms: number, callback: () => void): () => void;
  now(): number;
  quiet(): boolean;
  show(): boolean;
  hide(): void;
}

/** One notice per observed physical Wi-Fi link loss, with route state as a display guard. */
export class WifiGuidance {
  private phase: 'unarmed' | 'connected' | 'waiting' | 'elapsed' = 'unarmed';
  private bothDownSince: number | undefined;
  private wait?: () => void;
  private dismiss?: () => void;

  constructor(private readonly effects: WifiGuidanceEffects) {}

  observe(paths: WifiPaths): void {
    if (paths.wifiLink === true) {
      this.reset();
      this.phase = 'connected';
      return;
    }
    if (paths.wifiLink === null) {
      this.reset();
      return;
    }
    if (paths.wifi === false && paths.other === false) this.bothDownSince ??= this.effects.now();
    else {
      this.bothDownSince = undefined;
      this.hideNotice();
      if (this.phase === 'elapsed') this.cancelWait();
    }
    if (this.phase === 'unarmed') return;
    if (this.effects.quiet()) {
      this.reset();
      return;
    }
    if (this.phase === 'connected') {
      this.phase = 'waiting';
      this.wait = this.effects.after(WIFI_GUIDANCE.offlineMs, () => {
        this.wait = undefined;
        this.phase = 'elapsed';
        this.maybeShow();
      });
    }
    this.maybeShow();
  }

  private maybeShow(): void {
    if (this.phase !== 'elapsed') return;
    if (this.effects.quiet()) {
      this.suppress();
      return;
    }
    if (this.bothDownSince === undefined || this.wait) return;
    const remaining = WIFI_GUIDANCE.handoffMs - (this.effects.now() - this.bothDownSince);
    if (remaining > 0) {
      this.wait = this.effects.after(remaining, () => {
        this.wait = undefined;
        this.maybeShow();
      });
      return;
    }
    this.phase = 'unarmed';
    if (!this.effects.show()) return;
    this.dismiss = this.effects.after(WIFI_GUIDANCE.visibleMs, () => {
      this.dismiss = undefined;
      this.effects.hide();
    });
  }

  suppress(): void {
    if (this.phase === 'waiting' || this.phase === 'elapsed') this.phase = 'unarmed';
    this.cancelWait();
    this.hideNotice();
  }

  private cancelWait(): void {
    this.wait?.();
    this.wait = undefined;
  }

  private hideNotice(): void {
    if (this.dismiss) {
      this.dismiss();
      this.dismiss = undefined;
      this.effects.hide();
    }
  }

  reset(): void {
    this.suppress();
    this.phase = 'unarmed';
    this.bothDownSince = undefined;
  }
}
