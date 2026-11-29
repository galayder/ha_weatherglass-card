import type { HassEntity, HomeAssistant } from "../types";
import { moonPath as realMoonPath, moonPhase } from "./moon";

/** Values of the `Condition` enum in the Rive file, in the same order. */
export type ConditionValue =
  | "sunny"
  | "clearNight"
  | "partlyCloudy"
  | "cloudy"
  | "fog"
  | "rainy"
  | "pouring"
  | "snowy"
  | "snowyRainy"
  | "hail"
  | "lightning"
  | "lightningRainy"
  | "windy"
  | "windyVariant"
  | "exceptional";

export interface ForecastItem {
  datetime: string;
  condition?: string;
  temperature?: number;
  templow?: number;
  /** Only in twice-daily forecasts. */
  is_daytime?: boolean;
  /** Cloud cover, %, where the provider gives it (hourly forecasts often do). */
  cloud_coverage?: number;
}

export interface DayValues {
  name: string;
  high: string;
  low: string;
  condition: ConditionValue;
  visible: boolean;
  /** The slot is at night: its icon shows the moon instead of the sun. */
  night: boolean;
  /**
   * Height on the temperature graph: the slot's temperature scaled 0..1 across
   * the visible slots (1 = warmest), or -1 without a temperature.
   */
  graph: number;
}

/** Values of the `TimeOfDay` enum in the Rive file. */
export type TimeOfDay = "morning" | "day" | "evening" | "night";

export interface WeatherValues {
  condition: ConditionValue;
  /** Morning / evening around sunrise and sunset, from sun.sun. */
  timeOfDay: TimeOfDay;
  /** timeOfDay === "night": icons show the moon. */
  isNight: boolean;
  /**
   * The elevation (degrees) the scene's light comes from: sun.sun's, lowered
   * near twilight under a thick overcast (see lightElevation).
   */
  sunElevation: number;
  /**
   * Where the sun is on its arc across the card: 0 at sunrise (left), 0.5 at
   * the top, 1 at sunset (right); a little outside 0..1 just before sunrise or
   * after sunset. moonPath is the same for the moon from its rising to its
   * setting, which run later than the sun's by its phase (see moonPath).
   */
  sunPath: number;
  moonPath: number;
  /**
   * How dark the text should be, 0 (white) to 1 (dark), from the estimated
   * luminance of the background behind it (condition, sun elevation, fog).
   */
  textDarkness: number;
  /** The background's colour behind the text (0xRRGGBB): text takes its hue. */
  textTint: number;
  /**
   * How foggy, 0..1: 1 for the "fog" condition, otherwise from the entity's
   * visibility (full fog under 1 km, light mist around 3 km, none from 5 km),
   * so any condition can come with fog.
   */
  fogAmount: number;
  /** Cloud cover 0..1 from the entity's cloud_coverage, or -1 without it. */
  cloudCover: number;
  /**
   * How much high and mid cloud there is that low cloud doesn't hide, 0..1,
   * or -1 when the provider doesn't report cloud layers. High cloud stays lit
   * at sunset and glows; a low deck stays grey.
   */
  highCloud: number;
  /**
   * 0..1: how strongly the sky is clearing in the next hours (hourly
   * forecast). A clearing usually means a gap near the horizon, letting low
   * sun under the cloud deck.
   */
  clearing: number;
  conditionLabel: string;
  location: string;
  /** Local time and date at HA's time zone, in its language: "Thu, Nov 12, 7:05 PM". */
  dateTime: string;
  temperature: string;
  highLow: string;
  /** Wind speed in km/h, or -1 when the provider doesn't report it. Drives cloud speed. */
  windSpeed: number;
  /** Lunar phase 0..1 (0 new, 0.5 full), mirrored in the southern hemisphere so the lit side is right. */
  moonPhase: number;
  /** Always five entries; slots without data have `visible: false`. */
  days: DayValues[];
}

const FORECAST_DAYS = 5;
const FALLBACK_CONDITION: ConditionValue = "cloudy";

const CONDITIONS: Record<string, ConditionValue> = {
  sunny: "sunny",
  "clear-night": "clearNight",
  partlycloudy: "partlyCloudy",
  cloudy: "cloudy",
  fog: "fog",
  rainy: "rainy",
  pouring: "pouring",
  snowy: "snowy",
  "snowy-rainy": "snowyRainy",
  hail: "hail",
  lightning: "lightning",
  "lightning-rainy": "lightningRainy",
  windy: "windy",
  "windy-variant": "windyVariant",
  exceptional: "exceptional",
};

/** Maps an HA weather condition to the Rive `Condition` enum; unknown → cloudy. */
export function toConditionValue(haCondition: string | undefined): ConditionValue {
  return (haCondition && CONDITIONS[haCondition]) || FALLBACK_CONDITION;
}

const EMPTY_DAY: DayValues = { name: "", high: "", low: "", condition: FALLBACK_CONDITION, visible: false, night: false, graph: -1 };

export type ForecastType = "daily" | "hourly" | "twice_daily";

/** The options of HA's Weather forecast card that change what is shown. */
export interface WeatherOptions {
  /** Replaces the location text (the entity's friendly name). */
  name?: string;
  forecastType?: ForecastType;
  /** Whole degrees when true (default), one decimal when false. */
  roundTemperature?: boolean;
  /** Attribute shown instead of today's high / low, e.g. "humidity". */
  secondaryAttribute?: string;
  now?: Date;
  /** The hourly forecast, when the entity has one: tells whether the sky is clearing. */
  hourly?: ForecastItem[];
}

export function buildWeatherValues(
  hass: HomeAssistant,
  entityId: string,
  forecast: ForecastItem[] | undefined,
  options: WeatherOptions = {},
): WeatherValues {
  const entity = hass.states[entityId];
  const type = options.forecastType ?? "daily";
  const round = options.roundTemperature ?? true;
  const degrees = (n: number) => (round ? Math.round(n) || 0 : Math.round(n * 10) / 10 || 0);

  const days = forecastSlots(hass, forecast, FORECAST_DAYS, type, round);

  const time = timeOfDay(hass, entity);
  const paths = lightPaths(hass, time, options.now ?? new Date(), moonPhase(options.now ?? new Date()));
  const condition = toConditionValue(entity?.state);
  const light = lightElevation(sunElevation(hass, time), condition, cloudCover(entity));
  return {
    condition,
    timeOfDay: time,
    isNight: time === "night",
    sunElevation: light,
    sunPath: paths.sun,
    moonPath: paths.moon,
    textDarkness: textDarkness(condition, light, fogAmount(entity)),
    textTint: backgroundColor(condition, light, fogAmount(entity)),
    fogAmount: fogAmount(entity),
    cloudCover: cloudCover(entity),
    highCloud: highCloud(entity),
    clearing: clearing(entity, options.hourly, options.now ?? new Date()),
    conditionLabel: entity ? hass.formatEntityState(entity) : "",
    location: options.name ?? stringAttr(entity, "friendly_name"),
    dateTime: formatDateTime(options.now ?? new Date(), hass.locale.language, hass.config.time_zone),
    temperature: hasTemperature(entity)
      ? hass.formatEntityAttributeValue(entity!, "temperature", degrees(entity!.attributes.temperature as number))
      : "",
    highLow: options.secondaryAttribute
      ? secondaryInfo(hass, entity, options.secondaryAttribute)
      : type === "hourly"
        ? ""
        : highLow(hass, entity, forecast?.[0], degrees),
    windSpeed: windKmh(entity),
    moonPhase: hemispherePhase(moonPhase(options.now ?? new Date()), hass.config.latitude),
    days,
  };
}

/** `count` forecast slots; slots without data are hidden (`visible: false`). */
export function forecastSlots(
  hass: HomeAssistant,
  forecast: ForecastItem[] | undefined,
  count: number,
  type: ForecastType,
  round = true,
): DayValues[] {
  const degrees = (n: number) => (round ? Math.round(n) || 0 : Math.round(n * 10) / 10 || 0);
  const isNightAt = type === "hourly" ? nightTest(hass) : undefined;
  const items = (forecast ?? []).slice(0, count);
  const graph = graphHeights(items.map((item) => item.temperature));
  const slots = items.map((item, i) => ({
    ...toDayValues(item, hass.locale.language, hass.config.time_zone, type, degrees, round),
    night: type === "twice_daily" ? item.is_daytime === false : (isNightAt?.(new Date(item.datetime)) ?? false),
    graph: graph[i],
  }));
  while (slots.length < count) slots.push({ ...EMPTY_DAY });
  return slots;
}

/** Temperatures scaled 0..1 between the coldest and warmest (0.5 when all equal); -1 where missing. */
function graphHeights(temperatures: (number | undefined)[]): number[] {
  const known = temperatures.filter((t): t is number => typeof t === "number" && Number.isFinite(t));
  const min = Math.min(...known);
  const max = Math.max(...known);
  return temperatures.map((t) =>
    typeof t !== "number" || !Number.isFinite(t) ? -1 : max > min ? (t - min) / (max - min) : 0.5);
}

const DAY_MS = 86_400_000;
const mod = (n: number, m: number) => ((n % m) + m) % m;

/**
 * Night test for a moment, from sun.sun's next setting and rising. Sunsets and
 * sunrises repeat roughly daily, so a moment is at night when its time since
 * sunset (mod 24 h) is shorter than the night (sunrise - sunset, mod 24 h).
 */
function nightTest(hass: HomeAssistant): ((at: Date) => boolean) | undefined {
  const sun = hass.states["sun.sun"];
  const rising = Date.parse(String(sun?.attributes.next_rising ?? ""));
  const setting = Date.parse(String(sun?.attributes.next_setting ?? ""));
  if (Number.isNaN(rising) || Number.isNaN(setting)) return undefined;
  const nightLength = mod(rising - setting, DAY_MS);
  return (at) => mod(at.getTime() - setting, DAY_MS) < nightLength;
}

function toDayValues(
  item: ForecastItem,
  language: string,
  timeZone: string,
  type: ForecastType,
  degrees: (n: number) => number,
  round: boolean,
): Omit<DayValues, "night" | "graph"> {
  const numbers = new Intl.NumberFormat(language, { maximumFractionDigits: round ? 0 : 1 });
  const format = (n: number | undefined) => (typeof n === "number" ? `${numbers.format(degrees(n))}°` : "");
  const date = new Date(item.datetime);
  const label: Intl.DateTimeFormatOptions = type === "hourly" ? { hour: "numeric", timeZone } : { weekday: "short", timeZone };
  return {
    name: Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat(language, label).format(date),
    high: format(item.temperature),
    low: format(item.templow),
    condition: toConditionValue(item.condition),
    visible: true,
  };
}

function highLow(
  hass: HomeAssistant,
  entity: HassEntity | undefined,
  today: ForecastItem | undefined,
  degrees: (n: number) => number,
): string {
  if (!entity || !today || !hasTemperature(entity)) return "";
  // HA formats an undefined value as the entity's current temperature, so only
  // pass numbers; a missing high or low is left out rather than faked.
  return [today.temperature, today.templow]
    .filter((n): n is number => typeof n === "number")
    .map((n) => hass.formatEntityAttributeValue(entity, "temperature", degrees(n)))
    .join(" / ");
}

/** The chosen attribute, formatted by HA (value and unit), or "" when the entity lacks it. */
function secondaryInfo(hass: HomeAssistant, entity: HassEntity | undefined, attribute: string): string {
  const value = entity?.attributes[attribute];
  if (!entity || value === undefined || value === null) return "";
  return hass.formatEntityAttributeValue(entity, attribute);
}

const WIND_TO_KMH: Record<string, number> = {
  "km/h": 1,
  "m/s": 3.6,
  mph: 1.609344,
  kn: 1.852,
  "ft/s": 1.09728,
};

function windKmh(entity: HassEntity | undefined): number {
  const speed = entity?.attributes.wind_speed;
  const unit = entity?.attributes.wind_speed_unit;
  const factor = typeof unit === "string" ? WIND_TO_KMH[unit] : undefined;
  return typeof speed === "number" && factor !== undefined ? speed * factor : -1;
}

/** In the southern hemisphere the moon is seen upside down: waxing is lit on the left. */
function hemispherePhase(phase: number, latitude: number | undefined): number {
  return latitude !== undefined && latitude < 0 ? (1 - phase) % 1 : phase;
}

/** sun.sun's elevation, or a typical value for day (45°) / night (-30°) without one. */
function sunElevation(hass: HomeAssistant, time: TimeOfDay): number {
  const sun = hass.states["sun.sun"];
  const elevation = sun?.attributes.elevation;
  if (typeof elevation === "number" && Number.isFinite(elevation)) return elevation;
  if (sun) return sun.state === "above_horizon" ? 45 : -30;
  return time === "night" ? -30 : 45;
}

/**
 * Cover typical of each condition, for when the provider reports none.
 * Rain, snow and storms come from thicker cloud than a plain overcast.
 */
const TYPICAL_COVER: Partial<Record<ConditionValue, number>> = {
  partlyCloudy: 0.5, cloudy: 1, fog: 1, rainy: 1, pouring: 1, snowy: 1, snowyRainy: 1,
  hail: 1, lightning: 0.9, lightningRainy: 1, exceptional: 0.8,
};
const THICK_CLOUD: Partial<Record<ConditionValue, number>> = {
  rainy: 1.15, snowy: 1.15, snowyRainy: 1.15, pouring: 1.3, hail: 1.3, lightningRainy: 1.3, lightning: 1.2,
};
/** Degrees of sun descent a thick overcast's dimming is worth near twilight. */
const OVERCAST_DIM = 4.5;

/**
 * The elevation the sky's light looks like it comes from. A thick overcast
 * passes only a fraction of the low sun's light: near twilight, where the
 * light falls by about ten times every 4–5°, that is like the sun standing
 * several degrees lower, so an overcast dusk gets dark well before a clear
 * one. In daylight the difference doesn't show, so the shift fades out as
 * the sun climbs (none from 15° up). Scattered cloud dims nothing.
 */
export function lightElevation(elevation: number, condition: ConditionValue, cover: number): number {
  const c = cover >= 0 ? cover : TYPICAL_COVER[condition] ?? 0;
  const t = Math.min(1, Math.max(0, (c - 0.55) / 0.45));
  const thick = t * t * (3 - 2 * t) * (THICK_CLOUD[condition] ?? 1);
  const fade = Math.min(1, Math.max(0, (15 - elevation) / 13));
  return Math.round((elevation - OVERCAST_DIM * thick * fade) * 100) / 100;
}

/** How far past either end of its arc the sun or moon is placed. */
const PATH_OVERSHOOT = 0.3;

/**
 * Sun and moon positions along their arcs, from sun.sun's next rising and
 * setting. Yesterday's / tomorrow's times are taken as a day off today's, which
 * is minutes out at most. Outside its own span each light is placed just past
 * the nearer end of its arc, so it rises from the left and sets to the right.
 */
function lightPaths(hass: HomeAssistant, time: TimeOfDay, now: Date, phase: number): { sun: number; moon: number } {
  const sun = hass.states["sun.sun"];
  const rising = dateAttr(sun, "next_rising")?.getTime();
  const setting = dateAttr(sun, "next_setting")?.getTime();
  const fallback = time === "night" ? { sun: 1 + PATH_OVERSHOOT, moon: 0.5 } : { sun: 0.5, moon: 1 + PATH_OVERSHOOT };
  if (rising === undefined || setting === undefined) return fallback;
  const t = now.getTime();
  const clampPath = (p: number) => Math.min(1 + PATH_OVERSHOOT, Math.max(-PATH_OVERSHOOT, p));
  // Outside a span, measure from whichever of its ends is nearer.
  const outside = (sinceEnd: number, untilStart: number, span: number) =>
    sinceEnd < untilStart ? 1 + sinceEnd / span : -untilStart / span;

  // The latest sunrise, and how long the sun is up.
  const sunrise = rising - DAY_MS;
  const dayLength = (((setting - rising) % DAY_MS) + DAY_MS) % DAY_MS;
  const nightLength = DAY_MS - dayLength;
  if (dayLength <= 0 || nightLength <= 0) return fallback;
  let sunPath: number;
  if (setting < rising) {
    // Sun up.
    sunPath = (t - sunrise) / dayLength;
  } else {
    // Sun down: it set a day before its next setting.
    const sunset = setting - DAY_MS;
    sunPath = outside(t - sunset, rising - t, dayLength);
  }
  // The moon from its real rising and setting where the place is known;
  // otherwise estimated from its phase and the sun's day.
  const { latitude, longitude } = hass.config;
  const real = latitude !== undefined && longitude !== undefined ? realMoonPath(now, latitude, longitude) : undefined;
  return { sun: clampPath(sunPath), moon: clampPath(real ?? moonPath(t, sunrise, dayLength, phase)) };
}

/** A lunar day: the moon rises about 50 minutes later each day. */
const LUNAR_DAY_MS = 24.84 * 3_600_000;

/**
 * Where the moon is on its arc (0 rising, 1 setting, outside 0..1 below the
 * horizon). It crosses the meridian a phase's worth of a lunar day after the
 * sun: with the sun at new moon, at dusk at first quarter, at midnight at
 * full moon, at dawn at last quarter. Its arc lasts about as long as the
 * sun's day when new and as long as the night when full (it is then
 * opposite the sun in the sky), so a winter full moon rises at sunset and
 * stays up all night, and a young crescent follows the sun down soon after.
 */
function moonPath(t: number, sunrise: number, dayLength: number, phase: number): number {
  const noon = sunrise + dayLength / 2;
  const lit = (1 - Math.cos(2 * Math.PI * phase)) / 2;
  const arc = dayLength + (DAY_MS - 2 * dayLength) * lit;
  const transit = noon + phase * LUNAR_DAY_MS;
  // Of the nearby transits, the arc this moment is on, or nearest to.
  let best = Infinity;
  let path = 0;
  for (let k = -2; k <= 1; k++) {
    const p = (t - (transit + k * LUNAR_DAY_MS - arc / 2)) / arc;
    const off = p < 0 ? -p : p > 1 ? p - 1 : 0;
    if (off < best) {
      best = off;
      path = p;
    }
  }
  return path;
}

function dateAttr(entity: HassEntity | undefined, attribute: string): Date | undefined {
  const value = entity?.attributes[attribute];
  const date = typeof value === "string" ? new Date(value) : undefined;
  return date && !Number.isNaN(date.getTime()) ? date : undefined;
}

function percentAttr(entity: HassEntity | undefined, name: string): number | undefined {
  const v = entity?.attributes[name];
  return typeof v === "number" && Number.isFinite(v) ? Math.min(100, Math.max(0, v)) / 100 : undefined;
}

function cloudCover(entity: HassEntity | undefined): number {
  return percentAttr(entity, "cloud_coverage") ?? -1;
}

/**
 * High and mid cloud not hidden behind low cloud. Uses per-layer cover
 * (cloud_coverage_low / _mid / _high) when present — not standard in HA, but
 * some setups (and the dev preview) provide it.
 */
function highCloud(entity: HassEntity | undefined): number {
  const low = percentAttr(entity, "cloud_coverage_low");
  const mid = percentAttr(entity, "cloud_coverage_mid");
  const high = percentAttr(entity, "cloud_coverage_high");
  if (low === undefined || mid === undefined || high === undefined) return -1;
  // From the ground you see the base of the lowest layer: a layer only shows
  // (and glows) where the layers below leave gaps. High cloud stays sunlit
  // longest and glows most; a mid deck glows less, the more solid it is
  // (thick altostratus stays grey); a low deck hides both.
  const visibleHigh = high * (1 - mid) * (1 - low);
  const visibleMid = mid * (1 - low) * 0.5 * (1 - 0.6 * mid);
  return Math.round(Math.min(1, visibleHigh + visibleMid) * 1000) / 1000;
}

const CLEAR_CONDITIONS = new Set(["sunny", "clear-night", "partlycloudy"]);

/** How strongly the sky clears in the coming ~3 hours, 0..1. */
function clearing(entity: HassEntity | undefined, hourly: ForecastItem[] | undefined, now: Date): number {
  const soon = (hourly ?? []).filter((item) => {
    const t = Date.parse(item.datetime) - now.getTime();
    return t > 0 && t <= 3.5 * 3_600_000;
  });
  if (!soon.length) return 0;
  // Only an imminent clearing puts the deck's edge near the horizon now: a
  // drop in cover an hour away counts fully, two hours away 60 %, three 30 %.
  const weight = (item: ForecastItem) => {
    const hours = (Date.parse(item.datetime) - now.getTime()) / 3_600_000;
    return Math.max(0, Math.min(1, 1.4 - 0.37 * hours));
  };
  const nowCover = cloudCover(entity);
  const withCover = soon.filter((i) => typeof i.cloud_coverage === "number");
  if (nowCover >= 0 && withCover.length) {
    const drop = Math.max(...withCover.map((i) => (nowCover - i.cloud_coverage! / 100) * weight(i)));
    return Math.round(Math.min(1, Math.max(0, (drop - 0.1) / 0.5)) * 1000) / 1000;
  }
  const clearSoon = Math.max(0, ...soon.map((i) => (i.condition && CLEAR_CONDITIONS.has(i.condition) ? weight(i) : 0)));
  return Math.round(clearSoon * 0.7 * 1000) / 1000;
}

/** Visibility (km) at or under which it's full fog, and from which there's none. */
const FOG_VISIBILITY = 1;
const CLEAR_VISIBILITY = 5;
const KM_PER = { km: 1, m: 0.001, mi: 1.609344, ft: 0.0003048 } as Record<string, number>;

function fogAmount(entity: HassEntity | undefined): number {
  if (entity?.state === "fog") return 1;
  const visibility = entity?.attributes.visibility;
  if (typeof visibility !== "number" || !Number.isFinite(visibility)) return 0;
  const unit = typeof entity?.attributes.visibility_unit === "string" ? entity.attributes.visibility_unit : "km";
  const km = visibility * (KM_PER[unit] ?? 1);
  const x = Math.min(1, Math.max(0, (CLEAR_VISIBILITY - km) / (CLEAR_VISIBILITY - FOG_VISIBILITY)));
  return Math.round(x * x * (3 - 2 * x) * 1000) / 1000;
}

/**
 * Typical relative luminance of the card's background behind its text, per
 * condition: the median over several moments (the clouds drift) of the
 * rendered card at night, blue hour (-3°), golden hour (5°) and day (40°). Text turns dark only where this is above
 * the point where dark and white text contrast equally (about 0.21).
 */
const BACKGROUND: Record<ConditionValue, [number, number, number, number]> = {
  sunny: [0.021, 0.132, 0.271, 0.309],
  clearNight: [0.021, 0.132, 0.271, 0.309],
  partlyCloudy: [0.032, 0.173, 0.273, 0.31],
  cloudy: [0.08, 0.187, 0.207, 0.413],
  fog: [0.036, 0.098, 0.46, 0.483],
  rainy: [0.06, 0.144, 0.158, 0.253],
  pouring: [0.066, 0.142, 0.159, 0.203],
  snowy: [0.086, 0.198, 0.241, 0.423],
  snowyRainy: [0.069, 0.165, 0.183, 0.325],
  hail: [0.057, 0.144, 0.161, 0.273],
  lightning: [0.042, 0.107, 0.123, 0.157],
  lightningRainy: [0.07, 0.111, 0.155, 0.152],
  windy: [0.024, 0.134, 0.273, 0.311],
  windyVariant: [0.053, 0.155, 0.295, 0.422],
  exceptional: [0.08, 0.16, 0.226, 0.339],
};
/** Sun elevations of the four columns above. */
const BACKGROUND_AT = [-10, -3, 5, 15];
/**
 * Background luminance at which dark and white text contrast equally. Text
 * is one or the other, never in between (a mid-grey on a mid-grey sky is the
 * worst of both); the card eases between them over time.
 */
const DARK_TEXT_FROM = 0.215;

/** Estimated background luminance behind the text. */
export function backgroundLuminance(condition: ConditionValue, elevation: number, fog = 0): number {
  const at = (row: [number, number, number, number]) => {
    if (elevation <= BACKGROUND_AT[0]) return row[0];
    for (let k = 1; k < BACKGROUND_AT.length; k++) {
      if (elevation <= BACKGROUND_AT[k]) {
        const t = (elevation - BACKGROUND_AT[k - 1]) / (BACKGROUND_AT[k] - BACKGROUND_AT[k - 1]);
        return row[k - 1] + (row[k] - row[k - 1]) * t;
      }
    }
    return row[3];
  };
  const own = at(BACKGROUND[condition]);
  return own + (at(BACKGROUND.fog) - own) * Math.min(1, Math.max(0, fog));
}

/** Median background colour behind the text, measured like BACKGROUND. */
const BACKGROUND_COLOR: Record<ConditionValue, [number, number, number, number]> = {
  sunny: [0x1a2746, 0x67618c, 0xb28375, 0x689bd0],
  clearNight: [0x1a2746, 0x67618c, 0xb28375, 0x689bd0],
  partlyCloudy: [0x25314f, 0x7c6d8d, 0xb48375, 0x689bd0],
  cloudy: [0x474f64, 0x6e788d, 0x747e93, 0xa4adb9],
  fog: [0x2f3541, 0x565861, 0xbbb3ad, 0xb4b9c0],
  rainy: [0x3e4556, 0x616a7e, 0x656f84, 0x828a98],
  pouring: [0x414858, 0x60697d, 0x666f84, 0x757d8a],
  snowy: [0x4a5267, 0x737b8f, 0x7e879a, 0xa6aeba],
  snowyRainy: [0x424a5d, 0x687185, 0x6d778c, 0x939ba8],
  hail: [0x3c4355, 0x616a7e, 0x667085, 0x878f9c],
  lightning: [0x343948, 0x535c6f, 0x596277, 0x686f7a],
  lightningRainy: [0x444b5a, 0x555e70, 0x646e83, 0x666d79],
  windy: [0x1d2a49, 0x68618c, 0xb38375, 0x6a9bd0],
  windyVariant: [0x35415c, 0x72688d, 0xb6887f, 0x93b1d1],
  exceptional: [0x485062, 0x686e80, 0x7d8294, 0x959ea8],
};

/** Estimated background colour behind the text (0xRRGGBB). */
export function backgroundColor(condition: ConditionValue, elevation: number, fog = 0): number {
  const channel = (c: number, shift: number) => (c >> shift) & 0xff;
  const at = (row: [number, number, number, number], shift: number) =>
    interpolate(row.map((c) => channel(c, shift)) as [number, number, number, number], elevation);
  const f = Math.min(1, Math.max(0, fog));
  const ch = (shift: number) => Math.round(at(BACKGROUND_COLOR[condition], shift) * (1 - f) + at(BACKGROUND_COLOR.fog, shift) * f);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** A value at the sun elevation, from the four BACKGROUND_AT columns. */
function interpolate(row: [number, number, number, number], elevation: number): number {
  if (elevation <= BACKGROUND_AT[0]) return row[0];
  for (let k = 1; k < BACKGROUND_AT.length; k++) {
    if (elevation <= BACKGROUND_AT[k]) {
      const t = (elevation - BACKGROUND_AT[k - 1]) / (BACKGROUND_AT[k] - BACKGROUND_AT[k - 1]);
      return row[k - 1] + (row[k] - row[k - 1]) * t;
    }
  }
  return row[3];
}

/** Text darkness for the background: 0 white, 1 dark. */
function textDarkness(condition: ConditionValue, elevation: number, fog = 0): number {
  return backgroundLuminance(condition, elevation, fog) >= DARK_TEXT_FROM ? 1 : 0;
}

/** Sun elevation (degrees) under which it is morning or evening rather than day. */
const LOW_SUN = 12;
/** Civil twilight: down to this elevation below the horizon it is still morning / evening. */
const TWILIGHT = -6;

/**
 * Time of day from sun.sun: morning or evening while the sun is low (or in
 * civil twilight), depending on whether it is rising; night below that.
 * Without sun.sun it is day, except for the provider's own "clear-night".
 */
function timeOfDay(hass: HomeAssistant, entity: HassEntity | undefined): TimeOfDay {
  const sun = hass.states["sun.sun"];
  if (!sun) return entity?.state === "clear-night" ? "night" : "day";
  const elevation = typeof sun.attributes.elevation === "number" ? sun.attributes.elevation : undefined;
  const lowSide: TimeOfDay = sun.attributes.rising === true ? "morning" : "evening";
  if (sun.state === "above_horizon") return elevation !== undefined && elevation < LOW_SUN ? lowSide : "day";
  return elevation !== undefined && elevation > TWILIGHT ? lowSide : "night";
}

export function formatDateTime(now: Date, language: string, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat(language, {
      weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone,
    }).format(now);
  } catch {
    // An unknown time zone from the server: fall back to the browser's.
    return new Intl.DateTimeFormat(language, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(now);
  }
}

function hasTemperature(entity: HassEntity | undefined): boolean {
  return typeof entity?.attributes.temperature === "number";
}

function stringAttr(entity: HassEntity | undefined, name: string): string {
  const value = entity?.attributes[name];
  return typeof value === "string" ? value : "";
}
