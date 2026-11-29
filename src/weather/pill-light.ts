// Direction from each third-row pill to the sun / moon, so each pill's rim
// highlight can face the light. Rive can't read laid-out positions, so the
// card works the geometry out from its own size and writes the directions to
// the view model.

/** Where the sun / moon is drawn: mirrors arcPos() in clouds.wgsl (points). */
export function lightPosition(width: number, height: number, path: number): { x: number; y: number } {
  const ARC_HORIZON = 108;
  const ARC_PEAK = 30;
  const ARC_INSET = 22;
  const horizon = Math.min(ARC_HORIZON, height * 0.62);
  const a = Math.PI * path;
  const half = width * 0.5;
  return { x: half - (half - ARC_INSET) * Math.cos(a), y: horizon - (horizon - ARC_PEAK) * Math.sin(a) };
}

/** Approximate centres of the four pills, as a share of the row's width (space-between, typical widths). */
const PILL_CENTRES = [0.12, 0.37, 0.64, 0.92];
const PADDING = 16;
const PILL_HEIGHT = 26;

/**
 * Unit vectors (x right, y down) from each pill towards the light at `path`
 * on the arc. Without a clear light (`lit` false: overcast, rain…) every pill
 * is lit from straight above, the soft default.
 */
export function pillLightDirections(width: number, height: number, path: number, lit: boolean): { x: number; y: number }[] {
  if (!lit || width <= 0 || height <= 0) return PILL_CENTRES.map(() => ({ x: 0, y: -1 }));
  const light = lightPosition(width, height, path);
  const pillY = height - PADDING - PILL_HEIGHT / 2;
  return PILL_CENTRES.map((share) => {
    const dx = light.x - (PADDING + (width - 2 * PADDING) * share);
    const dy = light.y - pillY;
    const length = Math.hypot(dx, dy) || 1;
    return { x: dx / length, y: dy / length };
  });
}
