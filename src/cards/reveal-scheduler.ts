/**
 * Decides when to fire a card's one-off "reveal" (text fade-in) for a given
 * target, usually the current Rive instance: at once when the data is ready,
 * otherwise after `waitMs`, and never twice for the same target.
 */
export class RevealScheduler<T> {
  private revealedFor?: T;
  private timer?: ReturnType<typeof setTimeout>;
  private timerFor?: T;

  constructor(
    private readonly fire: (target: T) => void,
    private readonly waitMs: number,
  ) {}

  request(target: T, ready: boolean): void {
    if (this.revealedFor === target) return;
    if (ready) {
      this.revealNow(target);
      return;
    }
    if (this.timer !== undefined && this.timerFor === target) return;
    this.clearTimer();
    this.timerFor = target;
    this.timer = setTimeout(() => this.revealNow(target), this.waitMs);
  }

  /** Forget the target and any pending timer (card detached or Rive recreated). */
  reset(): void {
    this.clearTimer();
    this.revealedFor = undefined;
  }

  private revealNow(target: T): void {
    this.clearTimer();
    this.revealedFor = target;
    this.fire(target);
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.timerFor = undefined;
  }
}
