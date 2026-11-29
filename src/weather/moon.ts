// The moon, from astronomy-engine: its phase from the date, and where it
// is on its arc across the card from its real rising and setting at a
// place. Computed on the device; no Moon integration or network needed.
import { Body, Horizon, Equator, MoonPhase, Observer, SearchRiseSet } from "astronomy-engine";

/** 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter; always in [0, 1). */
export function moonPhase(date: Date): number {
  return (MoonPhase(date) / 360) % 1;
}

const DAY_MS = 86_400_000;
/** How long the moon is taken to be up when only one end of its arc is known. */
const TYPICAL_ARC_MS = 12.4 * 3_600_000;

let cached: { key: string; path: number | undefined } | undefined;

/**
 * Where the moon is on its arc at a place: 0 as it rises, 1 as it sets,
 * below 0 before it rises and above 1 after it has set (how far, as a share
 * of the arc it is nearest). Undefined where it can't be told, as near the
 * poles when the moon doesn't rise or set for days.
 *
 * The answer changes slowly and the card asks often, so it is kept for the
 * minute and the place it was worked out for.
 */
export function moonPath(date: Date, latitude: number, longitude: number): number | undefined {
  const key = `${Math.floor(date.getTime() / 60_000)}|${latitude.toFixed(3)}|${longitude.toFixed(3)}`;
  if (cached?.key === key) return cached.path;
  let path: number | undefined;
  try {
    path = computeMoonPath(date, latitude, longitude);
  } catch {
    path = undefined;
  }
  cached = { key, path };
  return path;
}

function computeMoonPath(date: Date, latitude: number, longitude: number): number | undefined {
  const observer = new Observer(latitude, longitude, 0);
  const now = date.getTime();
  /** The last rising (direction +1) or setting (-1) at or before now. */
  const last = (direction: number): number | undefined => {
    let found: number | undefined;
    let from = new Date(now - 1.6 * DAY_MS);
    for (let i = 0; i < 4; i++) {
      const event = SearchRiseSet(Body.Moon, observer, direction, from, 2);
      if (!event || event.date.getTime() > now) break;
      found = event.date.getTime();
      from = new Date(found + 60_000);
    }
    return found;
  };
  const next = (direction: number): number | undefined => SearchRiseSet(Body.Moon, observer, direction, date, 2)?.date.getTime();

  const equator = Equator(Body.Moon, date, observer, true, true);
  const up = Horizon(date, observer, equator.ra, equator.dec, "normal").altitude > 0;
  if (up) {
    const rose = last(+1);
    const sets = next(-1);
    if (rose === undefined || sets === undefined || sets <= rose) return undefined;
    return (now - rose) / (sets - rose);
  }
  // Below the horizon: measured from whichever end of an arc is nearer.
  const set = last(-1);
  const rises = next(+1);
  if (set === undefined && rises === undefined) return undefined;
  const sinceSet = set === undefined ? Infinity : now - set;
  const untilRise = rises === undefined ? Infinity : rises - now;
  return sinceSet < untilRise ? 1 + sinceSet / TYPICAL_ARC_MS : -untilRise / TYPICAL_ARC_MS;
}
