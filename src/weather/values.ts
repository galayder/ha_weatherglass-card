import type { HassEntity, HomeAssistant } from "../types";
import { moonPhase } from "./moon";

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
  /** Sun elevation in degrees (sun.sun); sets where the scene draws the sun or moon. */
  sunElevation: number;
  /**
   * Where the sun is on its arc across the card: 0 at sunrise (left), 0.5 at
   * the top, 1 at sunset (right); a little outside 0..1 just before sunrise or
   * after sunset. moonPath is the same for the moon from sunset to sunrise.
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
  const paths = lightPaths(hass, time, options.now ?? new Date());
  return {
    condition: toConditionValue(entity?.state),
    timeOfDay: time,
    isNight: time === "night",
    sunElevation: sunElevation(hass, time),
    sunPath: paths.sun,
    moonPath: paths.moon,
    textDarkness: textDarkness(toConditionValue(entity?.state), sunElevation(hass, time), fogAmount(entity)),
    textTint: backgroundColor(toConditionValue(entity?.state), sunElevation(hass, time), fogAmount(entity)),
    fogAmount: fogAmount(entity),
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

/** How far past either end of its arc the sun or moon is placed. */
const PATH_OVERSHOOT = 0.3;

/**
 * Sun and moon positions along their arcs, from sun.sun's next rising and
 * setting. Yesterday's / tomorrow's times are taken as a day off today's, which
 * is minutes out at most. Outside its own span each light is placed just past
 * the nearer end of its arc, so it rises from the left and sets to the right.
 */
function lightPaths(hass: HomeAssistant, time: TimeOfDay, now: Date): { sun: number; moon: number } {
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

  if (setting < rising) {
    // Sun up: it rose a day before its next rising.
    const sunrise = rising - DAY_MS;
    const dayLength = setting - sunrise;
    const nightLength = DAY_MS - dayLength;
    if (dayLength <= 0 || nightLength <= 0) return fallback;
    return { sun: clampPath((t - sunrise) / dayLength), moon: clampPath(outside(t - sunrise, setting - t, nightLength)) };
  }
  // Sun down: it set a day before its next setting.
  const sunset = setting - DAY_MS;
  const nightLength = rising - sunset;
  const dayLength = setting - rising;
  if (dayLength <= 0 || nightLength <= 0) return fallback;
  return { sun: clampPath(outside(t - sunset, rising - t, dayLength)), moon: clampPath((t - sunset) / nightLength) };
}

function dateAttr(entity: HassEntity | undefined, attribute: string): Date | undefined {
  const value = entity?.attributes[attribute];
  const date = typeof value === "string" ? new Date(value) : undefined;
  return date && !Number.isNaN(date.getTime()) ? date : undefined;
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
  sunny: [0.022, 0.132, 0.271, 0.309],
  clearNight: [0.022, 0.132, 0.271, 0.309],
  partlyCloudy: [0.032, 0.173, 0.273, 0.31],
  cloudy: [0.075, 0.26, 0.363, 0.417],
  fog: [0.036, 0.099, 0.469, 0.483],
  rainy: [0.062, 0.162, 0.191, 0.217],
  pouring: [0.066, 0.158, 0.208, 0.203],
  snowy: [0.077, 0.216, 0.27, 0.441],
  snowyRainy: [0.069, 0.188, 0.272, 0.335],
  hail: [0.059, 0.184, 0.267, 0.283],
  lightning: [0.043, 0.057, 0.147, 0.161],
  lightningRainy: [0.068, 0.108, 0.169, 0.154],
  windy: [0.024, 0.134, 0.273, 0.311],
  windyVariant: [0.053, 0.156, 0.298, 0.422],
  exceptional: [0.076, 0.145, 0.272, 0.373],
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
  sunny: [0x1a2846, 0x67618c, 0xb28375, 0x689bd0],
  clearNight: [0x1a2846, 0x67618c, 0xb28375, 0x689bd0],
  partlyCloudy: [0x25314f, 0x7c6d8d, 0xb48375, 0x689bd0],
  cloudy: [0x454d61, 0x858b99, 0x9fa2a8, 0xa6adb8],
  fog: [0x2f3541, 0x57585f, 0xbeb5ab, 0xb4b9c0],
  rainy: [0x3f4657, 0x6a707a, 0x76797c, 0x7a818a],
  pouring: [0x424959, 0x686f7b, 0x787e89, 0x757d89],
  snowy: [0x454e61, 0x7c8088, 0x8e8d8d, 0xaab2be],
  snowyRainy: [0x424a5d, 0x727883, 0x8d8e91, 0x959daa],
  hail: [0x3d4456, 0x707783, 0x878d96, 0x89919e],
  lightning: [0x343a48, 0x404349, 0x656b73, 0x69707b],
  lightningRainy: [0x434a59, 0x565d68, 0x6d737a, 0x676e7a],
  windy: [0x1d2a49, 0x68618c, 0xb38375, 0x6a9bd0],
  windyVariant: [0x35415c, 0x72688d, 0xb8897f, 0x93b1d1],
  exceptional: [0x454d5f, 0x676870, 0x928d8a, 0x9da5b0],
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
