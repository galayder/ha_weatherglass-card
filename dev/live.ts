// Real weather for the dev page and the Rive preview, from AccuWeather:
// search a place, then fetch its current conditions and forecasts and shape
// them like Home Assistant's AccuWeather integration would (a weather entity,
// sun.sun, forecast subscriptions). Dev only; not part of the bundle.
//
// Needs a free AccuWeather API key (developer.accuweather.com) in .env.local:
//   VITE_ACCUWEATHER_API_KEY=...
// The free plan allows 50 calls a day; a place costs 4 (search, current,
// 5-day, 12-hour), and responses are cached for 30 minutes.
import type { ForecastItem, ForecastType } from "../src/weather/values";
import type { HassEntity } from "../src/types";

export interface Place {
  name: string;
  /** "Kyiv, Kyiv, Ukraine" */
  label: string;
  latitude: number;
  longitude: number;
  /** A rough size from AccuWeather's rank (0 when unknown): big cities first. */
  population: number;
  /** AccuWeather location key. */
  key: string;
  timeZone: string;
}

export interface LiveWeather {
  place: Place;
  timeZone: string;
  fetchedAt: number;
  /** Home Assistant condition, e.g. "partlycloudy", "clear-night". */
  condition: string;
  temperature: number;
  humidity: number;
  pressure: number;
  windSpeed: number;
  windBearing: number;
  uvIndex: number;
  /** km */
  visibility: number;
  /** Epoch ms of the coming days' sunrises and sunsets. */
  sunrises: number[];
  sunsets: number[];
  forecasts: Record<ForecastType, ForecastItem[]>;
}

const API = "https://dataservice.accuweather.com";

function apiKey(): string {
  const key = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_ACCUWEATHER_API_KEY
    ?? (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.VITE_ACCUWEATHER_API_KEY;
  if (!key) throw new Error("set VITE_ACCUWEATHER_API_KEY in .env.local (free key: developer.accuweather.com)");
  return key;
}

const cache = new Map<string, { at: number; data: unknown }>();
async function get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  const url = `${API}${path}?${new URLSearchParams({ apikey: apiKey(), ...params })}`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.data as T;
  const res = await fetch(url);
  if (res.status === 503 || res.status === 429) throw new Error("AccuWeather's daily call limit is used up (free plan: 50 a day)");
  if (res.status === 401) throw new Error("AccuWeather rejected the API key");
  if (!res.ok) throw new Error(`AccuWeather request failed (${res.status})`);
  const data = await res.json();
  cache.set(url, { at: Date.now(), data });
  return data as T;
}

// AccuWeather icon → Home Assistant condition (as HA's AccuWeather integration maps them).
const CONDITIONS: Record<string, number[]> = {
  "clear-night": [33, 34, 37],
  cloudy: [7, 8, 38],
  exceptional: [24, 30, 31],
  fog: [11],
  hail: [25],
  lightning: [15],
  "lightning-rainy": [16, 17, 41, 42],
  partlycloudy: [3, 4, 6, 35, 36],
  pouring: [18],
  rainy: [12, 13, 14, 26, 39, 40],
  snowy: [19, 20, 21, 22, 23, 43, 44],
  "snowy-rainy": [29],
  sunny: [1, 2, 5],
  windy: [32],
};
function condition(icon: number): string {
  for (const [name, icons] of Object.entries(CONDITIONS)) if (icons.includes(icon)) return name;
  return "exceptional";
}

interface AwLocation {
  Key: string;
  LocalizedName: string;
  Rank: number;
  Country: { LocalizedName: string };
  AdministrativeArea: { LocalizedName: string };
  GeoPosition: { Latitude: number; Longitude: number };
  TimeZone: { Name: string };
}

/**
 * Places matching `query`, biggest first (AccuWeather ranks them: lower is
 * bigger). Regions aren't places: "California" finds towns of that name.
 */
export async function searchPlaces(query: string): Promise<Place[]> {
  const found = await get<AwLocation[]>("/locations/v1/cities/search", { q: query, language: "en-us" });
  return [...found].sort((a, b) => a.Rank - b.Rank).slice(0, 6).map((r) => ({
    name: r.LocalizedName,
    label: [r.LocalizedName, r.AdministrativeArea?.LocalizedName, r.Country?.LocalizedName].filter(Boolean).join(", "),
    latitude: r.GeoPosition.Latitude,
    longitude: r.GeoPosition.Longitude,
    population: r.Rank <= 45 ? 1_000_000 : r.Rank <= 65 ? 100_000 : 10_000,
    key: r.Key,
    timeZone: r.TimeZone.Name,
  }));
}

export async function fetchWeather(place: Place): Promise<LiveWeather> {
  const [current] = await get<any[]>(`/currentconditions/v1/${place.key}`, { details: "true", language: "en-us" });
  const daily = await get<any>(`/forecasts/v1/daily/5day/${place.key}`, { details: "true", metric: "true", language: "en-us" });
  const hourly = await get<any[]>(`/forecasts/v1/hourly/12hour/${place.key}`, { metric: "true", language: "en-us" });
  const ms = (s: number) => s * 1000;

  const days: any[] = daily.DailyForecasts;
  const dailyItems: ForecastItem[] = days.map((d) => ({
    datetime: new Date(ms(d.EpochDate)).toISOString(),
    condition: condition(d.Day.Icon),
    temperature: d.Temperature.Maximum.Value,
    templow: d.Temperature.Minimum.Value,
  }));
  const hourlyItems: ForecastItem[] = hourly.map((h) => ({
    datetime: new Date(ms(h.EpochDateTime)).toISOString(),
    condition: condition(h.WeatherIcon),
    temperature: h.Temperature.Value,
  }));
  // AccuWeather's daily forecast has a day and a night part.
  const twice: ForecastItem[] = days.flatMap((d) => [
    { datetime: new Date(ms(d.EpochDate)).toISOString(), condition: condition(d.Day.Icon), temperature: d.Temperature.Maximum.Value, is_daytime: true },
    { datetime: new Date(ms(d.Sun.EpochSet ?? d.EpochDate + 43_200)).toISOString(), condition: condition(d.Night.Icon), temperature: d.Temperature.Minimum.Value, is_daytime: false },
  ]);

  return {
    place,
    timeZone: place.timeZone,
    fetchedAt: Date.now(),
    condition: condition(current.WeatherIcon),
    temperature: current.Temperature.Metric.Value,
    humidity: current.RelativeHumidity,
    pressure: current.Pressure.Metric.Value,
    windSpeed: current.Wind.Speed.Metric.Value,
    windBearing: current.Wind.Direction.Degrees,
    uvIndex: current.UVIndex ?? 0,
    visibility: current.Visibility?.Metric?.Value ?? 10,
    sunrises: days.map((d) => ms(d.Sun.EpochRise)).filter(Boolean),
    sunsets: days.map((d) => ms(d.Sun.EpochSet)).filter(Boolean),
    forecasts: { daily: dailyItems, hourly: hourlyItems, twice_daily: twice },
  };
}

/** The sun's elevation (degrees) at a place and moment (NOAA approximation). */
export function sunElevation(latitude: number, longitude: number, at: number): number {
  const rad = Math.PI / 180;
  const days = at / 86_400_000 + 2440587.5 - 2451545.0;
  const meanLon = (280.46 + 0.9856474 * days) % 360;
  const anomaly = ((357.528 + 0.9856003 * days) % 360) * rad;
  const eclLon = (meanLon + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * rad;
  const obliquity = (23.439 - 0.0000004 * days) * rad;
  const ra = Math.atan2(Math.cos(obliquity) * Math.sin(eclLon), Math.cos(eclLon));
  const dec = Math.asin(Math.sin(obliquity) * Math.sin(eclLon));
  const gmst = (18.697374558 + 24.06570982441908 * days) % 24;
  const hourAngle = ((gmst * 15 + longitude) * rad) - ra;
  const lat = latitude * rad;
  return Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(hourAngle)) / rad;
}

/** sun.sun's attributes for a place now, from the fetched sunrises / sunsets. */
export function sunState(live: LiveWeather, now: number) {
  const elevation = sunElevation(live.place.latitude, live.place.longitude, now);
  const later = sunElevation(live.place.latitude, live.place.longitude, now + 600_000);
  const next = (times: number[]) => times.find((t) => t > now) ?? times[times.length - 1] + 86_400_000;
  return {
    state: elevation > -0.833 ? "above_horizon" : "below_horizon",
    elevation,
    rising: later > elevation,
    next_rising: new Date(next(live.sunrises)).toISOString(),
    next_setting: new Date(next(live.sunsets)).toISOString(),
  };
}

/** The weather entity (as `entityId`) and sun.sun Home Assistant would show for it now. */
export function liveEntities(w: LiveWeather, entityId: string, now = Date.now()): Record<string, HassEntity> {
  const make = (entity_id: string, state: string, attributes: Record<string, unknown>): HassEntity =>
    ({ entity_id, state, attributes, last_changed: "", last_updated: new Date(now).toISOString() });
  const { state: sunUp, ...sunAttrs } = sunState(w, now);
  return {
    [entityId]: make(entityId, w.condition, {
      friendly_name: w.place.name,
      temperature: w.temperature,
      temperature_unit: "°C",
      humidity: w.humidity,
      visibility: w.visibility,
      visibility_unit: "km",
      pressure: w.pressure,
      pressure_unit: "hPa",
      wind_speed: w.windSpeed,
      wind_speed_unit: "km/h",
      wind_bearing: w.windBearing,
      uv_index: w.uvIndex,
      precipitation_unit: "mm",
      supported_features: 7,
    }),
    "sun.sun": make("sun.sun", sunUp, sunAttrs),
  };
}
