// Real weather for the dev page and the Rive preview: search a place, then
// fetch its current conditions and forecasts and shape them like a Home
// Assistant weather entity, sun.sun and forecast subscriptions would.
// The weather is from MET Norway (api.met.no, free, no key), the provider
// Home Assistant sets up by default; places, the time zone and sunrise /
// sunset come from Open-Meteo, as MET Norway has no place search.
// Dev only; not part of the bundle.
import type { ForecastItem, ForecastType } from "../src/weather/values";
import type { HassEntity } from "../src/types";

export interface Place {
  name: string;
  /** "Kyiv, Kyiv City, Ukraine" */
  label: string;
  latitude: number;
  longitude: number;
  /** 0 when unknown. */
  population: number;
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
  /** km; MET Norway doesn't report it. */
  visibility?: number;
  /** Cloud cover, %: total and per layer. */
  cloudCover: number;
  cloudLow: number;
  cloudMid: number;
  cloudHigh: number;
  /** Epoch ms of today's / tomorrow's sunrise and sunset. */
  sunrises: number[];
  sunsets: number[];
  forecasts: Record<ForecastType, ForecastItem[]>;
}

// MET Norway symbol code ("partlycloudy_day", "heavyrainshowersandthunder_night",
// "fog") → Home Assistant condition, as HA's Met.no integration maps them.
function condition(symbol: string | undefined, isDay: boolean): string {
  const code = (symbol ?? "").split("_")[0];
  if (!code) return "exceptional";
  if (code.includes("thunder")) return "lightning-rainy";
  if (code === "clearsky") return isDay ? "sunny" : "clear-night";
  if (code === "fair" || code === "partlycloudy") return "partlycloudy";
  if (code === "cloudy") return "cloudy";
  if (code === "fog") return "fog";
  if (code.includes("sleet")) return "snowy-rainy";
  if (code.includes("snow")) return "snowy";
  if (code.startsWith("heavyrain")) return "pouring";
  if (code.includes("rain")) return "rainy";
  return "exceptional";
}

/**
 * Towns and cities matching `query`, biggest first. Open-Meteo's search only
 * knows places, not regions: "California" finds the towns called California.
 */
export async function searchPlaces(query: string): Promise<Place[]> {
  const url = `https://geocoding-api.open-meteo.com/v1/search?count=6&language=en&format=json&name=${encodeURIComponent(query)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Place search failed (${res.status})`);
  const data = (await res.json()) as {
    results?: { name: string; admin1?: string; country?: string; latitude: number; longitude: number; population?: number }[];
  };
  // Most likely first: the biggest places (a search for a common name finds
  // many small towns before the city you probably mean).
  const ranked = [...(data.results ?? [])].sort((a, b) => (b.population ?? 0) - (a.population ?? 0));
  return ranked.map((r) => ({
    name: r.name,
    label: [r.name, r.admin1, r.country].filter(Boolean).join(", "),
    latitude: r.latitude,
    longitude: r.longitude,
    population: r.population ?? 0,
  }));
}

// MET Norway asks every client to identify itself; browsers send their own.
const CLIENT = "weather-card-dev-preview/0.1";

interface MetEntry {
  time: string;
  data: {
    instant: { details: Record<string, number | undefined> };
    next_1_hours?: { summary: { symbol_code: string } };
    next_6_hours?: { summary: { symbol_code: string }; details?: Record<string, number | undefined> };
    next_12_hours?: { summary: { symbol_code: string } };
  };
}

export async function fetchWeather(place: Place): Promise<LiveWeather> {
  const at = `lat=${place.latitude.toFixed(4)}&lon=${place.longitude.toFixed(4)}`;
  const sunParams = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    daily: "sunrise,sunset",
    timezone: "auto",
    forecast_days: "8",
    timeformat: "unixtime",
  });
  const [metRes, sunRes] = await Promise.all([
    fetch(`https://api.met.no/weatherapi/locationforecast/2.0/complete?${at}`,
      typeof window === "undefined" ? { headers: { "User-Agent": CLIENT } } : undefined),
    fetch(`https://api.open-meteo.com/v1/forecast?${sunParams}`),
  ]);
  if (!metRes.ok) throw new Error(`Weather request failed (${metRes.status})`);
  if (!sunRes.ok) throw new Error(`Sun times request failed (${sunRes.status})`);
  const series: MetEntry[] = (await metRes.json()).properties.timeseries;
  const sun = await sunRes.json();
  const timeZone: string = sun.timezone;
  const ms = (s: number) => s * 1000;
  const now = Date.now();
  const sunrises: number[] = sun.daily.sunrise.map(ms);
  const sunsets: number[] = sun.daily.sunset.map(ms);
  const isDayAt = (t: number) => sunElevation(place.latitude, place.longitude, t) > -0.833;
  const symbol = (e: MetEntry) =>
    (e.data.next_1_hours ?? e.data.next_6_hours ?? e.data.next_12_hours)?.summary.symbol_code;

  // The entry for the current hour: the latest that has started.
  const times = series.map((e) => Date.parse(e.time));
  const nowIndex = Math.max(0, times.findIndex((t) => t > now) - 1);
  const current = series[nowIndex];
  const c = current.data.instant.details;

  // Hourly: MET Norway is hourly for about two days, then six-hourly.
  const hourly: ForecastItem[] = series.slice(nowIndex, nowIndex + 24).map((e, k) => ({
    datetime: e.time,
    condition: condition(symbol(e), isDayAt(times[nowIndex + k])),
    temperature: e.data.instant.details.air_temperature as number,
    cloud_coverage: e.data.instant.details.cloud_area_fraction,
  }));

  // Daily: each local day's entries; high and low over them (and their
  // six-hour spans), the condition from the entry nearest midday. Today has
  // only what is left of it.
  const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const hourOf = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" });
  const byDay = new Map<string, MetEntry[]>();
  for (const e of series.slice(nowIndex)) {
    const key = dayKey.format(new Date(e.time));
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key)!.push(e);
  }
  const days = [...byDay.values()].filter((entries) => entries.some((e) => symbol(e))).slice(0, 8);
  const span = (entries: MetEntry[]) => {
    const temps = entries.flatMap((e) => [
      e.data.instant.details.air_temperature,
      e.data.next_6_hours?.details?.air_temperature_max,
      e.data.next_6_hours?.details?.air_temperature_min,
    ]).filter((t): t is number => typeof t === "number");
    return { high: Math.max(...temps), low: Math.min(...temps) };
  };
  const nearest = (entries: MetEntry[], hour: number) => entries.filter((e) => symbol(e)).reduce((best, e) =>
    Math.abs(Number(hourOf.format(new Date(e.time))) - hour) < Math.abs(Number(hourOf.format(new Date(best.time))) - hour) ? e : best);
  const daySymbol = (e: MetEntry) => (e.data.next_12_hours ?? e.data.next_6_hours ?? e.data.next_1_hours)?.summary.symbol_code;
  const daily: ForecastItem[] = days.map((entries) => {
    const { high, low } = span(entries);
    return { datetime: entries[0].time, condition: condition(daySymbol(nearest(entries, 12)), true), temperature: high, templow: low };
  });
  // No twice-daily forecast either: a day half and a night half per day.
  const twice: ForecastItem[] = days.flatMap((entries, i) => {
    const { high, low } = span(entries);
    return [
      { datetime: entries[0].time, condition: condition(daySymbol(nearest(entries, 12)), true), temperature: high, is_daytime: true },
      {
        datetime: new Date(sunsets[i] ?? Date.parse(entries[entries.length - 1].time)).toISOString(),
        condition: condition(daySymbol(nearest(entries, 23)), false),
        temperature: low,
        is_daytime: false,
      },
    ];
  });

  return {
    place,
    timeZone,
    fetchedAt: now,
    condition: condition(symbol(current), isDayAt(now)),
    temperature: c.air_temperature as number,
    humidity: Math.round(c.relative_humidity as number),
    pressure: c.air_pressure_at_sea_level as number,
    windSpeed: Math.round((c.wind_speed ?? 0) * 3.6 * 10) / 10, // m/s → km/h
    windBearing: c.wind_from_direction ?? 0,
    uvIndex: c.ultraviolet_index_clear_sky ?? 0,
    cloudCover: c.cloud_area_fraction ?? 0,
    cloudLow: c.cloud_area_fraction_low ?? 0,
    cloudMid: c.cloud_area_fraction_medium ?? 0,
    cloudHigh: c.cloud_area_fraction_high ?? 0,
    sunrises,
    sunsets,
    forecasts: { daily, hourly, twice_daily: twice },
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
      ...(w.visibility === undefined ? {} : { visibility: w.visibility, visibility_unit: "km" }),
      pressure: w.pressure,
      pressure_unit: "hPa",
      wind_speed: w.windSpeed,
      wind_speed_unit: "km/h",
      wind_bearing: w.windBearing,
      uv_index: w.uvIndex,
      cloud_coverage: w.cloudCover,
      // Per-layer cover: not standard in HA, but the card uses it when present.
      cloud_coverage_low: w.cloudLow,
      cloud_coverage_mid: w.cloudMid,
      cloud_coverage_high: w.cloudHigh,
      precipitation_unit: "mm",
      supported_features: 7,
    }),
    "sun.sun": make("sun.sun", sunUp, sunAttrs),
  };
}
