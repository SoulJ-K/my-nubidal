/** Display preference only: never acknowledges a notice or pauses the pet's life. */
export class PetVisibility {
  private reasons = new Set<string>();
  private muted = new Set<string>();
  constructor(public hidden = false, private readonly save: (hidden: boolean) => void = () => {}) {}

  update(reasons: readonly string[]): boolean {
    this.reasons = new Set(reasons);
    for (const key of this.muted) if (!this.reasons.has(key)) this.muted.delete(key);
    return !this.hidden || [...this.reasons].some(key => this.allows(key));
  }

  allows(key: string): boolean { return !this.hidden || this.reasons.has(key) && !this.muted.has(key); }

  setHidden(hidden: boolean): void {
    // Persist before changing the UI, so a failed write leaves the previous choice intact.
    if (hidden !== this.hidden) this.save(hidden);
    this.hidden = hidden;
    this.muted = hidden ? new Set(this.reasons) : new Set();
  }

  /** A deliberate click on a notification can reopen this round after hiding it. */
  reveal(key: string): void { this.muted.delete(key); }
}

export const noticeVisibilityKey = (item: { kind: string; id: string; round: number }): string =>
  `notice:${item.kind}:${item.id}:${item.round}`;
