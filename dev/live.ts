// Real weather for the dev page and the Rive preview: search a place, then
// fetch its current conditions and forecasts and shape them like a Home
// Assistant weather entity, sun.sun and forecast subscriptions would.
// Two free, keyless sources, combined:
// - MET Norway (api.met.no), the provider Home Assistant sets up by default,
//   comes first: conditions, temperature, wind, humidity, pressure, cloud
//   cover per layer, the hourly and daily forecasts.
// - Open-Meteo fills in what MET Norway doesn't return: place search, the
//   time zone, sunrise / sunset, visibility, the real (not clear-sky) UV
//   index, the part of today already past for today's high and low, and
//   thunderstorms (MET Norway only forecasts thunder for the Nordic region).
//   It also stands in for anything MET Norway leaves out of a reply, and
//   for all of it if MET Norway can't be reached.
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
  /** Where the weather came from: MET Norway with Open-Meteo's additions, or Open-Meteo alone. */
  source: "met.no + open-meteo" | "open-meteo";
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
function metCondition(symbol: string | undefined, isDay: boolean): string {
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

// WMO weather code → Home Assistant condition (as HA's Open-Meteo integration maps them).
function wmoCondition(code: number, isDay: boolean): string {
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

/** MET Norway's time series for a place, or undefined when it can't be had. */
async function fetchMet(place: Place): Promise<MetEntry[] | undefined> {
  try {
    const at = `lat=${place.latitude.toFixed(4)}&lon=${place.longitude.toFixed(4)}`;
    const res = await fetch(`https://api.met.no/weatherapi/locationforecast/2.0/complete?${at}`,
      typeof window === "undefined" ? { headers: { "User-Agent": CLIENT } } : undefined);
    if (!res.ok) return undefined;
    const series: MetEntry[] | undefined = (await res.json())?.properties?.timeseries;
    return series?.length ? series : undefined;
  } catch {
    return undefined;
  }
}

/** Open-Meteo's reply for a place: everything, so it can fill any gap. */
async function fetchOpenMeteo(place: Place) {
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
  return res.json();
}

export async function fetchWeather(place: Place): Promise<LiveWeather> {
  const [series, d] = await Promise.all([fetchMet(place), fetchOpenMeteo(place)]);
  const timeZone: string = d.timezone;
  const ms = (s: number) => s * 1000;
  const now = Date.now();
  const sunrises: number[] = d.daily.sunrise.map(ms);
  const sunsets: number[] = d.daily.sunset.map(ms);

  // ---- Open-Meteo: the additions, and the fallback for everything else --------
  const omTimes: number[] = d.hourly.time.map(ms);
  const omNow = Math.max(0, omTimes.findIndex((t) => t > now) - 1);
  const omHourly: ForecastItem[] = omTimes.slice(omNow, omNow + 24).map((t, k) => {
    const i = omNow + k;
    return {
      datetime: new Date(t).toISOString(),
      condition: wmoCondition(d.hourly.weather_code[i], d.hourly.is_day[i] === 1),
      temperature: d.hourly.temperature_2m[i],
      cloud_coverage: d.hourly.cloud_cover?.[i],
    };
  });
  const omDaily: ForecastItem[] = d.daily.time.map((t: number, i: number) => ({
    datetime: new Date(ms(t)).toISOString(),
    condition: wmoCondition(d.daily.weather_code[i], true),
    temperature: d.daily.temperature_2m_max[i],
    templow: d.daily.temperature_2m_min[i],
  }));
  const twiceDaily = (days: ForecastItem[], nights: (string | undefined)[]): ForecastItem[] => days.flatMap((day, i) => [
    { ...day, is_daytime: true, templow: undefined },
    {
      datetime: new Date(sunsets[i] ?? Date.parse(day.datetime)).toISOString(),
      condition: nights[i] ?? day.condition ?? "exceptional",
      temperature: day.templow as number,
      is_daytime: false,
    },
  ]);
  const visibility = (d.hourly.visibility?.[omNow] ?? 10000) / 1000;
  const openMeteo: LiveWeather = {
    place,
    timeZone,
    fetchedAt: now,
    source: "open-meteo",
    condition: wmoCondition(d.current.weather_code, d.current.is_day === 1),
    temperature: d.current.temperature_2m,
    humidity: d.current.relative_humidity_2m,
    pressure: d.current.pressure_msl,
    windSpeed: d.current.wind_speed_10m,
    windBearing: d.current.wind_direction_10m,
    uvIndex: d.current.uv_index ?? 0,
    visibility,
    cloudCover: d.current.cloud_cover,
    cloudLow: d.current.cloud_cover_low,
    cloudMid: d.current.cloud_cover_mid,
    cloudHigh: d.current.cloud_cover_high,
    sunrises,
    sunsets,
    forecasts: {
      daily: omDaily,
      hourly: omHourly,
      twice_daily: twiceDaily(omDaily, d.daily.weather_code.map((code: number) => wmoCondition(code, false))),
    },
  };
  if (!series) return openMeteo;

  // ---- MET Norway first ---------------------------------------------------------
  // Thunder is Open-Meteo's to add: where it forecasts a thunderstorm and
  // MET Norway has cloud or precipitation, the storm stands.
  const STORMY = new Set(["lightning-rainy", "hail"]);
  const CAN_STORM = new Set(["cloudy", "rainy", "pouring", "snowy-rainy", "snowy", "exceptional"]);
  const withThunder = (met: string, om: string | null | undefined) => (om && STORMY.has(om) && CAN_STORM.has(met) ? om : met);
  const omHour = new Map(omHourly.map((h) => [Date.parse(h.datetime), h.condition]));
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
    condition: withThunder(metCondition(symbol(e), isDayAt(times[nowIndex + k])), omHour.get(times[nowIndex + k])),
    temperature: e.data.instant.details.air_temperature as number,
    cloud_coverage: e.data.instant.details.cloud_area_fraction,
  }));

  // Daily: each local day's entries; high and low over them (and their
  // six-hour spans), the condition from the entry nearest midday.
  const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const hourOf = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" });
  const byDay = new Map<string, MetEntry[]>();
  for (const e of series.slice(nowIndex)) {
    const key = dayKey.format(new Date(e.time));
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key)!.push(e);
  }
  const days = [...byDay.entries()].filter(([, entries]) => entries.some((e) => symbol(e))).slice(0, 8);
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
  // MET Norway only has what is left of today: the hours already past come
  // from Open-Meteo's high and low for the same local day.
  const omDay = new Map<string, ForecastItem>(omDaily.map((day) => [dayKey.format(new Date(day.datetime)), day]));
  const today = dayKey.format(new Date(now));
  const daily: ForecastItem[] = days.map(([key, entries]) => {
    let { high, low } = span(entries);
    const past = key === today ? omDay.get(key) : undefined;
    if (past) {
      high = Math.max(high, past.temperature as number);
      low = Math.min(low, past.templow as number);
    }
    const condition = withThunder(metCondition(daySymbol(nearest(entries, 12)), true), omDay.get(key)?.condition);
    return { datetime: entries[0].time, condition, temperature: high, templow: low };
  });
  const nights = days.map(([key, entries]) => withThunder(metCondition(daySymbol(nearest(entries, 23)), false), omDay.get(key)?.condition));

  // Each value from MET Norway when it has it, else Open-Meteo's.
  const pick = (met: number | undefined, fallback: number) => (typeof met === "number" && Number.isFinite(met) ? met : fallback);
  return {
    ...openMeteo,
    source: "met.no + open-meteo",
    condition: symbol(current) ? withThunder(metCondition(symbol(current), isDayAt(now)), openMeteo.condition) : openMeteo.condition,
    temperature: pick(c.air_temperature, openMeteo.temperature),
    humidity: Math.round(pick(c.relative_humidity, openMeteo.humidity)),
    pressure: pick(c.air_pressure_at_sea_level, openMeteo.pressure),
    windSpeed: typeof c.wind_speed === "number" ? Math.round(c.wind_speed * 3.6 * 10) / 10 : openMeteo.windSpeed, // m/s → km/h
    windBearing: pick(c.wind_from_direction, openMeteo.windBearing),
    cloudCover: pick(c.cloud_area_fraction, openMeteo.cloudCover),
    cloudLow: pick(c.cloud_area_fraction_low, openMeteo.cloudLow),
    cloudMid: pick(c.cloud_area_fraction_medium, openMeteo.cloudMid),
    cloudHigh: pick(c.cloud_area_fraction_high, openMeteo.cloudHigh),
    forecasts: {
      daily: daily.length ? daily : omDaily,
      hourly: hourly.length ? hourly : omHourly,
      twice_daily: daily.length ? twiceDaily(daily, nights) : openMeteo.forecasts.twice_daily,
    },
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
