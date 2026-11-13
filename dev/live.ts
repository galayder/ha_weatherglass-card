// Real weather for the dev page, from Open-Meteo (free, no key): search a
// place, then fetch its current conditions and forecasts and shape them like
// a Home Assistant weather entity, sun.sun and forecast subscriptions would.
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
  /** km */
  visibility: number;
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

// WMO weather code → Home Assistant condition (as HA's Open-Meteo integration maps them).
function condition(code: number, isDay: boolean): string {
  if (code === 0 || code === 1) return isDay ? "sunny" : "clear-night";
  if (code === 2) return "partlycloudy";
  if (code === 3) return "cloudy";
  if (code === 45 || code === 48) return "fog";
  if (code === 65 || code === 82) return "pouring";
  if (code === 66 || code === 67) return "snowy-rainy";
  if ([71, 73, 75, 77, 85, 86].includes(code)) return "snowy";
  if (code === 95) return "lightning-rainy";
  if (code === 96 || code === 99) return "hail";
  if (code >= 51 && code <= 81) return "rainy";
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

export async function fetchWeather(place: Place): Promise<LiveWeather> {
  const params = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: "temperature_2m,relative_humidity_2m,is_day,weather_code,wind_speed_10m,wind_direction_10m,pressure_msl,uv_index,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high",
    hourly: "temperature_2m,weather_code,is_day,visibility,cloud_cover",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset",
    timezone: "auto",
    forecast_days: "8",
    wind_speed_unit: "kmh",
    timeformat: "unixtime",
  });
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`);
  if (!res.ok) throw new Error(`Weather request failed (${res.status})`);
  const d = await res.json();
  const ms = (s: number) => s * 1000;
  const now = Date.now();

  const hourlyTimes: number[] = d.hourly.time.map(ms);
  const nowIndex = Math.max(0, hourlyTimes.findIndex((t) => t > now) - 1);
  const hourly: ForecastItem[] = hourlyTimes.slice(nowIndex, nowIndex + 24).map((t, k) => {
    const i = nowIndex + k;
    return {
      datetime: new Date(t).toISOString(),
      condition: condition(d.hourly.weather_code[i], d.hourly.is_day[i] === 1),
      temperature: d.hourly.temperature_2m[i],
      cloud_coverage: d.hourly.cloud_cover?.[i],
    };
  });
  const daily: ForecastItem[] = d.daily.time.map((t: number, i: number) => ({
    datetime: new Date(ms(t)).toISOString(),
    condition: condition(d.daily.weather_code[i], true),
    temperature: d.daily.temperature_2m_max[i],
    templow: d.daily.temperature_2m_min[i],
  }));
  // Open-Meteo has no twice-daily forecast: a day half and a night half per day.
  const twice: ForecastItem[] = daily.flatMap((day, i) => [
    { ...day, is_daytime: true, templow: undefined },
    {
      datetime: new Date(ms(d.daily.sunset[i])).toISOString(),
      condition: condition(d.daily.weather_code[i], false),
      temperature: d.daily.temperature_2m_min[i],
      is_daytime: false,
    },
  ]);

  return {
    place,
    timeZone: d.timezone,
    fetchedAt: now,
    condition: condition(d.current.weather_code, d.current.is_day === 1),
    temperature: d.current.temperature_2m,
    humidity: d.current.relative_humidity_2m,
    pressure: d.current.pressure_msl,
    windSpeed: d.current.wind_speed_10m,
    windBearing: d.current.wind_direction_10m,
    uvIndex: d.current.uv_index ?? 0,
    visibility: (d.hourly.visibility?.[nowIndex] ?? 10000) / 1000,
    cloudCover: d.current.cloud_cover,
    cloudLow: d.current.cloud_cover_low,
    cloudMid: d.current.cloud_cover_mid,
    cloudHigh: d.current.cloud_cover_high,
    sunrises: d.daily.sunrise.map(ms),
    sunsets: d.daily.sunset.map(ms),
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
      visibility: w.visibility,
      visibility_unit: "km",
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
