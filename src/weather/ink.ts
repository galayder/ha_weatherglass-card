// Text colours that follow the sky behind them: the light / dark side is
// chosen for contrast, the colour itself takes the background's hue — dark
// text is a deep shade of it (deep navy on a blue day, umber at golden hour),
// light text a white faintly tinted towards it.

const MUTED_ALPHA = { light: 0xd9, dark: 0xc8 };

type Rgb = { r: number; g: number; b: number };

const pack = (a: number, { r, g, b }: Rgb): number =>
  ((Math.round(a) << 24) | (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)) >>> 0;
const mix = (x: number, y: number, t: number) => x + (y - x) * t;
const mixRgb = (x: Rgb, y: Rgb, t: number): Rgb => ({ r: mix(x.r, y.r, t), g: mix(x.g, y.g, t), b: mix(x.b, y.b, t) });
const unpackRgb = (c: number): Rgb => ({ r: (c >>> 16) & 0xff, g: (c >>> 8) & 0xff, b: c & 0xff });

/** The background's hue at a set brightness (0..255 for its brightest channel). */
function shade(tint: Rgb, peak: number, saturate: number): Rgb {
  const grey = (tint.r + tint.g + tint.b) / 3;
  const s = {
    r: grey + (tint.r - grey) * saturate,
    g: grey + (tint.g - grey) * saturate,
    b: grey + (tint.b - grey) * saturate,
  };
  const top = Math.max(s.r, s.g, s.b, 1);
  const k = peak / top;
  return { r: Math.max(0, s.r * k), g: Math.max(0, s.g * k), b: Math.max(0, s.b * k) };
}

export interface Ink {
  /** 0 light text .. 1 dark text. */
  darkness: number;
  /** The background colour behind the text, 0xRRGGBB. */
  tint: number;
}

/** Blend two ink settings (for easing a change). */
export function mixInk(a: Ink, b: Ink, t: number): Ink {
  const c = mixRgb(unpackRgb(a.tint), unpackRgb(b.tint), t);
  return { darkness: mix(a.darkness, b.darkness, t), tint: pack(0, c) & 0xffffff };
}

/**
 * Text, muted-text and halo colours (0xAARRGGBB). The halo is the opposite
 * tone and faint: a soft shadow in the sky's deep shade behind light text, a
 * soft glow behind dark text.
 */
export function inkColors(ink: Ink): { text: number; muted: number; halo: number } {
  const t = Math.min(1, Math.max(0, ink.darkness));
  const tint = unpackRgb(ink.tint);
  const light = mixRgb({ r: 255, g: 255, b: 255 }, shade(tint, 255, 1.6), 0.14);
  const dark = shade(tint, 58, 1.35);
  const rgb = mixRgb(light, dark, t);
  return {
    text: pack(0xff, rgb),
    muted: pack(mix(MUTED_ALPHA.light, MUTED_ALPHA.dark, t), rgb),
    halo: t < 0.5
      ? pack(0x1a * (1 - 2 * t), shade(tint, 30, 1.2))
      : pack(0x20 * (2 * t - 1), light),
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
