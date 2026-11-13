import type { HassEntity, HomeAssistant } from "../types";
import {
  buildWeatherValues,
  forecastSlots,
  type DayValues,
  type ForecastItem,
  type WeatherOptions,
  type WeatherValues,
} from "./values";

/** Everything the Rive details dialog (artboard "Details") shows. */
export interface DetailsValues extends WeatherValues {
  /** Eight hourly slots (Day view model; `high` is the temperature, `low` empty). */
  hours: DayValues[];
  wind: { label: string; value: string; direction: string; /** degrees the wind comes from, -1 unknown */ bearing: number };
  humidity: { label: string; value: string; /** 0..100, -1 unknown */ level: number };
  pressure: { label: string; value: string };
  uv: { label: string; value: string };
  sun: {
    sunriseLabel: string;
    sunrise: string;
    sunsetLabel: string;
    sunset: string;
    /** 0 at sunrise, 1 at sunset, -1 while the sun is down. */
    progress: number;
  };
}

const HOURS = 8;
const DASH = "—";
const POINTS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

/** 16-point compass abbreviation for a bearing in degrees. */
export function compassPoint(bearing: number): string {
  return POINTS[Math.round((((bearing % 360) + 360) % 360) / 22.5) % 16];
}

export function buildDetailsValues(
  hass: HomeAssistant,
  entityId: string,
  hourly: ForecastItem[] | undefined,
  options: WeatherOptions = {},
): DetailsValues {
  const entity = hass.states[entityId];
  const base = buildWeatherValues(hass, entityId, undefined, { ...options, forecastType: "hourly", hourly: hourly ?? undefined });
  const now = options.now ?? new Date();
  const bearing = numberAttr(entity, "wind_bearing");
  const humidity = numberAttr(entity, "humidity");
  return {
    ...base,
    hours: forecastSlots(hass, hourly, HOURS, "hourly", options.roundTemperature ?? true),
    wind: {
      label: attrName(hass, entity, "wind_speed"),
      value: attrValue(hass, entity, "wind_speed"),
      direction: bearing === undefined ? "" : compassPoint(bearing),
      bearing: bearing ?? -1,
    },
    humidity: {
      label: attrName(hass, entity, "humidity"),
      value: attrValue(hass, entity, "humidity"),
      level: humidity === undefined ? -1 : Math.min(100, Math.max(0, humidity)),
    },
    pressure: { label: attrName(hass, entity, "pressure"), value: attrValue(hass, entity, "pressure") },
    uv: { label: attrName(hass, entity, "uv_index"), value: attrValue(hass, entity, "uv_index") },
    sun: sunValues(hass, now),
  };
}

function sunValues(hass: HomeAssistant, now: Date): DetailsValues["sun"] {
  const sun = hass.states["sun.sun"];
  const rising = dateAttr(sun, "next_rising");
  const setting = dateAttr(sun, "next_setting");
  const time = (d: Date | undefined) =>
    d
      ? new Intl.DateTimeFormat(hass.locale.language, { hour: "numeric", minute: "2-digit", timeZone: hass.config.time_zone }).format(d)
      : DASH;
  let progress = -1;
  if (sun?.state === "above_horizon" && rising && setting) {
    // While the sun is up, next_rising is tomorrow: today's sunrise was a day earlier.
    const sunrise = rising.getTime() - 86_400_000;
    const span = setting.getTime() - sunrise;
    if (span > 0) progress = Math.min(1, Math.max(0, (now.getTime() - sunrise) / span));
  }
  return {
    sunriseLabel: sun ? attrName(hass, sun, "next_rising") : "",
    sunrise: time(rising),
    sunsetLabel: sun ? attrName(hass, sun, "next_setting") : "",
    sunset: time(setting),
    progress,
  };
}

function attrName(hass: HomeAssistant, entity: HassEntity | undefined, attribute: string): string {
  if (entity && hass.formatEntityAttributeName) return hass.formatEntityAttributeName(entity, attribute);
  return attribute.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

function attrValue(hass: HomeAssistant, entity: HassEntity | undefined, attribute: string): string {
  const value = entity?.attributes[attribute];
  return entity && value !== undefined && value !== null ? hass.formatEntityAttributeValue(entity, attribute) : DASH;
}

function numberAttr(entity: HassEntity | undefined, attribute: string): number | undefined {
  const value = entity?.attributes[attribute];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function dateAttr(entity: HassEntity | undefined, attribute: string): Date | undefined {
  const value = entity?.attributes[attribute];
  const date = typeof value === "string" ? new Date(value) : undefined;
  return date && !Number.isNaN(date.getTime()) ? date : undefined;
}
