// Text colours that follow the sky: white on dark skies, dark slate on bright
// ones, blended in between so the change is gradual.

const WHITE = { a: 0xff, r: 0xff, g: 0xff, b: 0xff };
const DARK = { a: 0xff, r: 0x1a, g: 0x22, b: 0x30 };
const MUTED_ALPHA = { light: 0xd9, dark: 0xc2 };

type Argb = { a: number; r: number; g: number; b: number };

const pack = ({ a, r, g, b }: Argb): number =>
  ((Math.round(a) << 24) | (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)) >>> 0;
const mix = (x: number, y: number, t: number) => x + (y - x) * t;

/**
 * Text, muted-text and halo colours (0xAARRGGBB) for a text darkness 0
 * (white) .. 1 (dark). The halo is the opposite tone, faint: a soft shadow
 * behind white text, a soft glow behind dark text.
 */
export function inkColors(darkness: number): { text: number; muted: number; halo: number } {
  const t = Math.min(1, Math.max(0, darkness));
  const rgb = { r: mix(WHITE.r, DARK.r, t), g: mix(WHITE.g, DARK.g, t), b: mix(WHITE.b, DARK.b, t) };
  return {
    text: pack({ a: 0xff, ...rgb }),
    muted: pack({ a: mix(MUTED_ALPHA.light, MUTED_ALPHA.dark, t), ...rgb }),
    halo: t < 0.5
      ? pack({ a: 0x66 * (1 - 2 * t), r: 0, g: 0, b: 0 })
      : pack({ a: 0x73 * (2 * t - 1), r: 0xff, g: 0xff, b: 0xff }),
  };
}

/** Eases a 0..1 level towards each new target over `duration` ms, calling `write` every frame. */
export class LevelFade {
  private current?: number;
  private target?: number;
  private frame?: number;

  constructor(
    private readonly write: (level: number) => void,
    private readonly duration = 800,
    // Wrapped: called as a method, the bare browser functions throw "Illegal invocation".
    private readonly schedule: (step: (now: number) => void) => number = (step) => requestAnimationFrame(step),
    private readonly cancel: (handle: number) => void = (handle) => cancelAnimationFrame(handle),
  ) {}

  /** Start easing to `target`; the first value (and any repeat while idle) is written at once. */
  to(target: number): void {
    // Already heading there: let the running fade finish rather than restart it.
    if (this.frame !== undefined && this.target === target) return;
    this.target = target;
    if (this.current === undefined || (this.frame === undefined && this.current === target)) {
      this.current = target;
      this.write(target);
      return;
    }
    this.stop();
    const from = this.current;
    let start: number | undefined;
    const step = (now: number) => {
      start ??= now;
      const x = Math.min(1, (now - start) / this.duration);
      const eased = x * x * (3 - 2 * x);
      this.current = from + (target - from) * eased;
      this.write(this.current);
      this.frame = x < 1 ? this.schedule(step) : undefined;
    };
    this.frame = this.schedule(step);
  }

  /** Jump to `value` without writing it (the next `to` eases from here). */
  set(value: number): void {
    this.stop();
    this.current = value;
    this.target = value;
  }

  stop(): void {
    if (this.frame !== undefined) this.cancel(this.frame);
    this.frame = undefined;
  }
}
