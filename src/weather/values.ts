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
}

export interface DayValues {
  name: string;
  high: string;
  low: string;
  condition: ConditionValue;
  visible: boolean;
}

export interface WeatherValues {
  condition: ConditionValue;
  isNight: boolean;
  conditionLabel: string;
  location: string;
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

const EMPTY_DAY: DayValues = { name: "", high: "", low: "", condition: FALLBACK_CONDITION, visible: false };

export function buildWeatherValues(
  hass: HomeAssistant,
  entityId: string,
  forecast: ForecastItem[] | undefined,
  nameOverride?: string,
  now: Date = new Date(),
): WeatherValues {
  const entity = hass.states[entityId];
  const language = hass.locale.language;

  const days = (forecast ?? [])
    .slice(0, FORECAST_DAYS)
    .map((item) => toDayValues(item, language, hass.config.time_zone));
  while (days.length < FORECAST_DAYS) days.push({ ...EMPTY_DAY });

  return {
    condition: toConditionValue(entity?.state),
    isNight: isNight(hass, entity),
    conditionLabel: entity ? hass.formatEntityState(entity) : "",
    location: nameOverride ?? stringAttr(entity, "friendly_name"),
    temperature: hasTemperature(entity)
      ? hass.formatEntityAttributeValue(entity!, "temperature", wholeDegrees(entity!.attributes.temperature as number))
      : "",
    highLow: highLow(hass, entity, forecast?.[0]),
    windSpeed: windKmh(entity),
    moonPhase: hemispherePhase(moonPhase(now), hass.config.latitude),
    days,
  };
}

function toDayValues(item: ForecastItem, language: string, timeZone: string): DayValues {
  const degrees = new Intl.NumberFormat(language, { maximumFractionDigits: 0 });
  const format = (n: number | undefined) => (typeof n === "number" ? `${degrees.format(wholeDegrees(n))}°` : "");
  const date = new Date(item.datetime);
  return {
    name: Number.isNaN(date.getTime())
      ? ""
      : new Intl.DateTimeFormat(language, { weekday: "short", timeZone }).format(date),
    high: format(item.temperature),
    low: format(item.templow),
    condition: toConditionValue(item.condition),
    visible: true,
  };
}

function highLow(hass: HomeAssistant, entity: HassEntity | undefined, today: ForecastItem | undefined): string {
  if (!entity || !today || !hasTemperature(entity)) return "";
  // HA formats an undefined value as the entity's current temperature, so only
  // pass numbers; a missing high or low is left out rather than faked.
  return [today.temperature, today.templow]
    .filter((n): n is number => typeof n === "number")
    .map((n) => hass.formatEntityAttributeValue(entity, "temperature", wholeDegrees(n)))
    .join(" / ");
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

/** Temperatures are shown in whole degrees; `|| 0` turns -0 into 0. */
function wholeDegrees(n: number): number {
  return Math.round(n) || 0;
}

function isNight(hass: HomeAssistant, entity: HassEntity | undefined): boolean {
  const sun = hass.states["sun.sun"];
  if (sun) return sun.state === "below_horizon";
  return entity?.state === "clear-night";
}

function hasTemperature(entity: HassEntity | undefined): boolean {
  return typeof entity?.attributes.temperature === "number";
}

function stringAttr(entity: HassEntity | undefined, name: string): string {
  const value = entity?.attributes[name];
  return typeof value === "string" ? value : "";
}
