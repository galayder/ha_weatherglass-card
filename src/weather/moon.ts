// Lunar phase from the date alone (no Moon integration needed).
// Mean synodic month from a reference new moon; accurate to well under a day,
// which is far finer than an icon can show.

const SYNODIC_DAYS = 29.530588853;
/** New moon of 2000-01-06 18:14 UTC. */
const REFERENCE_NEW_MOON_MS = Date.UTC(2000, 0, 6, 18, 14);
const DAY_MS = 86_400_000;

/** 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter; always in [0, 1). */
export function moonPhase(date: Date): number {
  const days = (date.getTime() - REFERENCE_NEW_MOON_MS) / DAY_MS;
  const phase = (days / SYNODIC_DAYS) % 1;
  return phase < 0 ? phase + 1 : phase;
}
