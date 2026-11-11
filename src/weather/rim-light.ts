// Colour and softness of the third-row pills' rim highlight, from the light
// that casts it: crisp white sun by day, warm and softer at golden hour
// (orange in the evening, peach in the morning), faint, cool and blurred
// moonlight at night, brighter the fuller the moon.

export interface RimStyle {
  /** Highlight colour (the side facing the light), 0xAARRGGBB. */
  color: number;
  /** The opposite side, lit by the sky instead: 0xAARRGGBB. */
  shade: number;
  /** Feather (blur) of the rim, points. */
  blur: number;
}

type Rgba = [number, number, number, number];

const DAY: Rgba = [0xff, 0xff, 0xff, 0x8c];
const EVENING: Rgba = [0xff, 0xa8, 0x62, 0x6a];
const MORNING: Rgba = [0xff, 0xcc, 0xa8, 0x6a];
const NIGHT_FULL: Rgba = [0xc8, 0xd4, 0xff, 0x52];
const NIGHT_NEW: Rgba = [0xc8, 0xd4, 0xff, 0x1c];
const BLUR = { day: 0.3, golden: 0.9, night: 2.2 };
// The shadow side picks up skylight: cool blue by day, violet at golden hour
// (the complement of the warm side), a faint navy at night.
const SHADE_DAY: Rgba = [0x9c, 0xc4, 0xff, 0x40];
const SHADE_EVENING: Rgba = [0xb0, 0x88, 0xe0, 0x38];
const SHADE_MORNING: Rgba = [0xa8, 0x9c, 0xe8, 0x38];
const SHADE_NIGHT_FULL: Rgba = [0x50, 0x64, 0xa8, 0x2c];
const SHADE_NIGHT_NEW: Rgba = [0x30, 0x40, 0x78, 0x14];

const smooth = (lo: number, hi: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};
const mixRgba = (a: Rgba, b: Rgba, t: number): Rgba => a.map((v, i) => v + (b[i] - v) * t) as Rgba;
const pack = ([r, g, b, a]: Rgba) =>
  ((Math.round(a) << 24) | (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)) >>> 0;
const unpack = (c: number): Rgba => [(c >>> 16) & 0xff, (c >>> 8) & 0xff, c & 0xff, (c >>> 24) & 0xff];

/**
 * `elevation`: sun elevation (degrees); `rising`: morning side; `illum`:
 * the moon's lit fraction 0..1.
 */
export function rimStyle(elevation: number, rising: boolean, illum: number): RimStyle {
  // 0 at night .. 1 in daylight, and how golden the low sun is in between.
  const day = smooth(-6, 2, elevation);
  const golden = 1 - smooth(4, 14, elevation);
  const night = mixRgba(NIGHT_NEW, NIGHT_FULL, Math.min(1, Math.max(0, illum)));
  const lowSun = rising ? MORNING : EVENING;
  const sunlit = mixRgba(DAY, lowSun, golden);
  const color = mixRgba(night, sunlit, day);
  const sunBlur = BLUR.day + (BLUR.golden - BLUR.day) * golden;
  const blur = BLUR.night + (sunBlur - BLUR.night) * day;
  const nightShade = mixRgba(SHADE_NIGHT_NEW, SHADE_NIGHT_FULL, Math.min(1, Math.max(0, illum)));
  const sunShade = mixRgba(SHADE_DAY, rising ? SHADE_MORNING : SHADE_EVENING, golden);
  const shade = mixRgba(nightShade, sunShade, day);
  return { color: pack(color), shade: pack(shade), blur };
}

/** Blend between two styles (for easing a change). */
export function mixRim(a: RimStyle, b: RimStyle, t: number): RimStyle {
  return {
    color: pack(mixRgba(unpack(a.color), unpack(b.color), t)),
    shade: pack(mixRgba(unpack(a.shade), unpack(b.shade), t)),
    blur: a.blur + (b.blur - a.blur) * t,
  };
}
