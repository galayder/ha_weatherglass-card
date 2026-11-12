// Dev page: the real rive-weather-card with a fake Home Assistant and controls
// for every input. Run `npm run dev:page`. Not part of the bundle.
import "../src/index";
import { moonPhase } from "../src/weather/moon";
import type { ForecastItem, ForecastType } from "../src/weather/values";
import type { HassEntity, HomeAssistant } from "../src/types";
import type { RiveWeatherCardConfig } from "../src/cards/rive-weather-card";
import { fetchWeather, searchPlaces, sunState, type LiveWeather, type Place } from "./live";

/** Real weather for a chosen place (Location panel); null for the manual controls. */
let live: LiveWeather | null = null;

// A minimal <ha-card> so the card's markup lays out like in Home Assistant.
if (!customElements.get("ha-card")) customElements.define("ha-card", class extends HTMLElement {});

// The weather conditions Home Assistant reports (providers such as AccuWeather
// or Open-Meteo are mapped onto these). "clear-night" is not listed: it is
// "sunny" at night, which the time-of-day switch produces, as providers do.
const CONDITIONS = [
  "sunny", "partlycloudy", "cloudy", "fog", "rainy", "pouring", "snowy",
  "snowy-rainy", "hail", "lightning", "lightning-rainy", "windy", "windy-variant", "exceptional",
] as const;
const LABELS: Record<string, string> = {
  sunny: "Sunny", "clear-night": "Clear, night", partlycloudy: "Partly cloudy", cloudy: "Cloudy", fog: "Fog",
  rainy: "Rainy", pouring: "Pouring", snowy: "Snowy", "snowy-rainy": "Snowy, rainy", hail: "Hail",
  lightning: "Lightning", "lightning-rainy": "Lightning, rainy", windy: "Windy", "windy-variant": "Windy",
  exceptional: "Exceptional",
};
const BUTTON_LABELS: Record<string, string> = {
  ...LABELS, sunny: "Clear / sunny", "snowy-rainy": "Sleet", "lightning-rainy": "Thunderstorm",
  lightning: "Lightning", "windy-variant": "Windy, cloudy",
};
type TimeOfDay = "morning" | "day" | "evening" | "night";
/** sun.sun attributes that put the card in each time of day. */
const SUN: Record<TimeOfDay, { state: string; elevation: number; rising: boolean }> = {
  morning: { state: "above_horizon", elevation: 5, rising: true },
  day: { state: "above_horizon", elevation: 35, rising: true },
  evening: { state: "above_horizon", elevation: 5, rising: false },
  night: { state: "below_horizon", elevation: -25, rising: false },
};
/** Conditions the forecast rotates through after day 1 (which follows the current one). */
const FORECAST_MIX = ["partlycloudy", "rainy", "sunny", "cloudy", "snowy", "lightning-rainy", "fog", "windy"];

const state = {
  condition: "partlycloudy" as string,
  time: "day" as TimeOfDay,
  elevation: SUN.day.elevation,
  rising: true,
  details: true,
  temperature: 4,
  high: 7,
  low: 2,
  wind: 7.6,
  bearing: 283,
  humidity: 85,
  visibility: 10,
  pressure: 1029.5,
  uv: 2,
  phase: moonPhase(new Date()),
  location: "Home",
  language: "en",
  mode: "both" as "both" | "current" | "forecast",
  forecastType: "daily" as ForecastType,
  secondary: "",
  round: true,
  tap: "details" as "details" | "more-info" | "none",
  width: 400,
};

// ---- moon phase: shift the page clock so the card computes the chosen phase ----
const RealDate = Date;
let clockOffsetMs = 0;
class ShiftedDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(RealDate.now() + clockOffsetMs);
    else super(...(args as [string]));
  }
  static override now(): number {
    return RealDate.now() + clockOffsetMs;
  }
}
globalThis.Date = ShiftedDate as DateConstructor;
const SYNODIC_MS = 29.530588853 * 86_400_000;
function setMoonPhase(target: number): void {
  clockOffsetMs = 0;
  const now = moonPhase(new Date());
  clockOffsetMs = ((((target - now) % 1) + 1) % 1) * SYNODIC_MS;
}

// ---- fake Home Assistant ------------------------------------------------------
const ENTITY = "weather.dev";
const subscribers = new Map<string, Set<(event: { forecast: ForecastItem[] }) => void>>();

function entity(entity_id: string, s: string, attributes: Record<string, unknown>): HassEntity {
  return { entity_id, state: s, attributes, last_changed: "", last_updated: new Date().toISOString() };
}

function forecast(type: ForecastType): ForecastItem[] {
  if (live) return live.forecasts[type];
  const start = new Date();
  start.setMinutes(0, 0, 0);
  const step = type === "hourly" ? 3_600_000 : type === "twice_daily" ? 43_200_000 : 86_400_000;
  const count = type === "hourly" ? 24 : type === "twice_daily" ? 10 : 7;
  return Array.from({ length: count }, (_, i) => {
    const condition = i === 0 ? reportedCondition() : FORECAST_MIX[(i - 1) % FORECAST_MIX.length];
    const swing = Math.sin(i * 1.3) * 3;
    const item: ForecastItem = {
      datetime: new Date(start.getTime() + i * step).toISOString(),
      condition: condition === "clear-night" ? "sunny" : condition,
      temperature: i === 0 ? state.high : Math.round((state.high + swing) * 10) / 10,
      templow: i === 0 ? state.low : Math.round((state.low + swing / 2) * 10) / 10,
    };
    if (type === "twice_daily") item.is_daytime = i % 2 === 0;
    if (type === "hourly") {
      item.temperature = Math.round((state.temperature + swing) * 10) / 10;
      delete item.templow;
    }
    return item;
  });
}

/** Providers report clear sky at night as "clear-night". */
function reportedCondition(): string {
  return state.condition === "sunny" && state.time === "night" ? "clear-night" : state.condition;
}

/**
 * Fake next_rising / next_setting that agree with the elevation slider, for a
 * 10-hour day peaking at 50°: the card places the sun (and moon) on their arcs
 * from these times.
 */
function sunTimes(now: number): { next_rising: string; next_setting: string } {
  const HOUR = 3_600_000;
  const DAY_LENGTH = 10 * HOUR;
  // Fraction of the day the sun is through: negative before sunrise, over 1 after sunset.
  const climb = Math.asin(Math.max(-1, Math.min(1, state.elevation / 50))) / Math.PI;
  const progress = state.rising ? climb : 1 - climb;
  const sunrise = now - progress * DAY_LENGTH;
  const iso = (t: number) => new Date(t).toISOString();
  if (progress < 0) return { next_rising: iso(sunrise), next_setting: iso(sunrise + DAY_LENGTH) };
  const sunset = sunrise + DAY_LENGTH;
  if (progress <= 1) return { next_rising: iso(sunrise + 24 * HOUR), next_setting: iso(sunset) };
  return { next_rising: iso(sunrise + 24 * HOUR), next_setting: iso(sunset + 24 * HOUR) };
}

function liveStates(w: LiveWeather): Record<string, HassEntity> {
  const sun = sunState(w, Date.now());
  const { state: sunUp, ...sunAttrs } = sun;
  return {
    [ENTITY]: entity(ENTITY, w.condition, {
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
    "sun.sun": entity("sun.sun", sunUp, sunAttrs),
  };
}

function buildHass(): HomeAssistant {
  const now = Date.now();
  const sunUp = state.elevation > -0.833;
  const sun = { state: sunUp ? "above_horizon" : "below_horizon", elevation: state.elevation, rising: state.rising };
  const states: Record<string, HassEntity> = live ? liveStates(live) : {
    [ENTITY]: entity(ENTITY, reportedCondition(), {
      friendly_name: state.location,
      temperature: state.temperature,
      temperature_unit: "°C",
      humidity: state.humidity,
      visibility: state.visibility,
      visibility_unit: "km",
      pressure: state.pressure,
      pressure_unit: "hPa",
      wind_speed: state.wind,
      wind_speed_unit: "km/h",
      wind_bearing: state.bearing,
      uv_index: state.uv,
      precipitation_unit: "mm",
      supported_features: 7, // daily + hourly + twice daily
    }),
    "sun.sun": entity("sun.sun", sun.state, {
      elevation: sun.elevation,
      rising: sun.rising,
      ...sunTimes(now),
    }),
  };
  const number = new Intl.NumberFormat(state.language, { maximumFractionDigits: 1 });
  const units: Record<string, string> = { temperature: "temperature_unit", pressure: "pressure_unit", wind_speed: "wind_speed_unit" };
  return {
    states,
    language: state.language,
    locale: { language: state.language },
    config: live
      ? { time_zone: live.timeZone, latitude: live.place.latitude }
      : { time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone, latitude: 50 },
    themes: { darkMode: true },
    callService: async () => undefined,
    connection: {
      subscribeMessage: async <T>(cb: (msg: T) => void, msg: Record<string, unknown>) => {
        const type = msg.forecast_type as string;
        const set = subscribers.get(type) ?? new Set();
        subscribers.set(type, set);
        const handler = cb as unknown as (event: { forecast: ForecastItem[] }) => void;
        set.add(handler);
        queueMicrotask(() => handler({ forecast: forecast(type as ForecastType) }));
        return async () => void set.delete(handler);
      },
    },
    formatEntityState: (e, s = e.state) => LABELS[s] ?? s,
    formatEntityAttributeValue: (e, attribute, value = e.attributes[attribute]) => {
      const text = typeof value === "number" ? number.format(value) : String(value);
      if (attribute === "humidity") return `${text}%`;
      const unit = units[attribute] ? e.attributes[units[attribute]] : undefined;
      return unit ? `${text} ${unit}` : text;
    },
    formatEntityAttributeName: (_e, attribute) => attribute.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
  };
}

// ---- the card ---------------------------------------------------------------------
type CardElement = HTMLElement & { setConfig(c: RiveWeatherCardConfig): void; hass?: HomeAssistant };
const stage = document.getElementById("stage")!;
const card = document.createElement("rive-weather-card") as CardElement;

function config(): RiveWeatherCardConfig {
  const c: RiveWeatherCardConfig = { type: "custom:rive-weather-card", entity: ENTITY, tap_action: state.tap };
  if (state.mode === "current") c.show_forecast = false;
  if (state.mode === "forecast") c.show_current = false;
  if (state.forecastType !== "daily") c.forecast_type = state.forecastType;
  if (state.secondary) c.secondary_info_attribute = state.secondary;
  if (!state.round) c.round_temperature = false;
  if (!state.details) c.show_details = false;
  return c;
}

let lastConfig = "";
function update(): void {
  // Live weather uses the real date (and so the real moon phase).
  if (live) clockOffsetMs = 0;
  else setMoonPhase(state.phase);
  stage.style.width = `${state.width}px`;
  const next = config();
  if (JSON.stringify(next) !== lastConfig) {
    lastConfig = JSON.stringify(next);
    card.setConfig(next);
  }
  card.hass = buildHass();
  // Push a fresh forecast to every open subscription (card and details dialog).
  for (const [type, set] of subscribers) for (const cb of set) cb({ forecast: forecast(type as ForecastType) });
}

update();
stage.appendChild(card);

// ---- controls ----------------------------------------------------------------------
const panel = document.getElementById("controls")!;
panel.innerHTML = `<h1>Rive Weather Card</h1><p class="hint">Fake Home Assistant · changes apply live</p>`;

function group(title: string): HTMLFieldSetElement {
  const f = document.createElement("fieldset");
  f.innerHTML = `<legend>${title}</legend>`;
  panel.appendChild(f);
  return f;
}

function segmented<K extends keyof typeof state>(parent: HTMLElement, key: K, options: [typeof state[K], string][], onPick?: () => void): (value: typeof state[K]) => void {
  const row = document.createElement("div");
  row.className = "segmented";
  const buttons = options.map(([value, label]) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.onclick = () => {
      mark(value);
      state[key] = value;
      onPick?.();
      update();
    };
    b.setAttribute("aria-pressed", String(state[key] === value));
    row.appendChild(b);
    return b;
  });
  const mark = (value: typeof state[K]) =>
    buttons.forEach((x, i) => x.setAttribute("aria-pressed", String(options[i][0] === value)));
  parent.appendChild(row);
  return mark;
}

function slider(parent: HTMLElement, key: keyof typeof state, label: string, min: number, max: number, step: number, fmt = (v: number) => String(v), onMove?: () => void): (value: number) => void {
  const l = document.createElement("label");
  l.innerHTML = `<span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${state[key]}"><output></output>`;
  const input = l.querySelector("input")!;
  const out = l.querySelector("output")!;
  out.textContent = fmt(Number(input.value));
  input.oninput = () => {
    (state[key] as number) = Number(input.value);
    out.textContent = fmt(Number(input.value));
    onMove?.();
    update();
  };
  parent.appendChild(l);
  return (value: number) => {
    input.value = String(value);
    out.textContent = fmt(value);
  };
}

function field(parent: HTMLElement, key: keyof typeof state, label: string, html: string, read: (el: HTMLInputElement & HTMLSelectElement) => unknown): void {
  const l = document.createElement("label");
  l.innerHTML = `<span>${label}</span>${html}<span></span>`;
  const el = l.querySelector("input, select") as HTMLInputElement & HTMLSelectElement;
  el.oninput = el.onchange = () => {
    (state[key] as unknown) = read(el);
    update();
  };
  parent.appendChild(l);
}

// Location: real weather for a place, from Open-Meteo
const locationGroup = group("Location (real weather)");
locationGroup.innerHTML += `
  <div class="segmented"><input type="text" placeholder="Search a city…" style="flex:1"><button>Search</button></div>
  <div class="conditions" data-results></div>
  <p class="hint" data-status>Manual: the controls below set the weather.</p>
  <div class="segmented"><button data-manual>Manual controls</button><button data-refresh>Refresh</button></div>`;
const searchInput = locationGroup.querySelector("input")!;
const searchButton = locationGroup.querySelector(".segmented button")!;
const results = locationGroup.querySelector("[data-results]")!;
const status = locationGroup.querySelector("[data-status]")!;
let refreshTimer: number | undefined;

async function useLive(place: Place): Promise<void> {
  status.textContent = `Loading ${place.label}…`;
  // Back to the real clock first (the moon-phase slider shifts it).
  clockOffsetMs = 0;
  try {
    live = await fetchWeather(place);
    const time = new Intl.DateTimeFormat(state.language, { timeZone: live.timeZone, hour: "numeric", minute: "2-digit" }).format(new Date());
    status.textContent = `Live: ${place.label} · ${time} local · ${live.condition}, ${live.temperature} °C. Weather controls below are ignored.`;
    update();
    window.clearInterval(refreshTimer);
    refreshTimer = window.setInterval(() => void useLive(place), 10 * 60_000);
  } catch (e) {
    status.textContent = `Couldn't load weather: ${(e as Error).message}`;
  }
}

async function search(): Promise<void> {
  const q = searchInput.value.trim();
  if (!q) return;
  results.textContent = "";
  status.textContent = "Searching…";
  try {
    const places = await searchPlaces(q);
    status.textContent = places.length ? "Pick a place:" : "No places found.";
    for (const p of places) {
      const b = document.createElement("button");
      b.textContent = p.label;
      b.onclick = () => {
        results.textContent = "";
        void useLive(p);
      };
      results.appendChild(b);
    }
  } catch (e) {
    status.textContent = `Search failed: ${(e as Error).message}`;
  }
}
searchButton.addEventListener("click", () => void search());
searchInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") void search();
});
locationGroup.querySelector<HTMLButtonElement>("[data-manual]")!.onclick = () => {
  live = null;
  window.clearInterval(refreshTimer);
  status.textContent = "Manual: the controls below set the weather.";
  update();
};
locationGroup.querySelector<HTMLButtonElement>("[data-refresh]")!.onclick = () => {
  if (live) void useLive(live.place);
};

// Conditions
const conditions = group("Condition");
const grid = document.createElement("div");
grid.className = "conditions";
const conditionButtons = CONDITIONS.map((c) => {
  const b = document.createElement("button");
  b.textContent = BUTTON_LABELS[c];
  b.setAttribute("aria-pressed", String(state.condition === c));
  b.onclick = () => {
    state.condition = c;
    conditionButtons.forEach((x, i) => x.setAttribute("aria-pressed", String(CONDITIONS[i] === c)));
    update();
  };
  grid.appendChild(b);
  return b;
});
conditions.appendChild(grid);
// Presets jump the sun to a typical elevation; the slider scrubs the whole
// sunrise / sunset cycle (sun.sun elevation, degrees) in between.
const markTime = segmented(conditions, "time", [["morning", "Morning"], ["day", "Day"], ["evening", "Evening"], ["night", "Night"]], () => {
  const sun = SUN[state.time];
  state.elevation = sun.elevation;
  state.rising = sun.rising;
  setElevation(sun.elevation);
  markRising(sun.rising);
});
const timeFor = (elevation: number, rising: boolean): TimeOfDay =>
  elevation < -6 ? "night" : elevation < 12 ? (rising ? "morning" : "evening") : "day";
const syncTime = () => {
  state.time = timeFor(state.elevation, state.rising);
  markTime(state.time);
};
const setElevation = slider(conditions, "elevation", "Sun elevation", -20, 60, 0.5, (v) => `${v}°`, syncTime);
const markRising = segmented(conditions, "rising", [[true, "Sun rising"], [false, "Sun setting"]], syncTime);
const phaseName = (v: number) =>
  v < 0.03 || v > 0.97 ? "new" : Math.abs(v - 0.25) < 0.03 ? "1st qtr" : Math.abs(v - 0.5) < 0.03 ? "full"
    : Math.abs(v - 0.75) < 0.03 ? "3rd qtr" : v < 0.5 ? `waxing ${v.toFixed(2)}` : `waning ${v.toFixed(2)}`;
slider(conditions, "phase", "Moon phase", 0, 0.99, 0.01, phaseName);

// Layout
const layout = group("Layout");
segmented(layout, "mode", [["both", "Full"], ["current", "Current only"], ["forecast", "Forecast only"]]);
segmented(layout, "details", [[true, "Details row"], [false, "No details row"]]);
segmented(layout, "forecastType", [["daily", "Daily"], ["hourly", "Hourly"], ["twice_daily", "Twice daily"]]);
slider(layout, "width", "Card width", 280, 640, 10, (v) => `${v}px`);

// Values
const values = group("Values");
slider(values, "temperature", "Temperature", -30, 45, 0.1, (v) => `${v}°`);
slider(values, "high", "Today high", -30, 45, 0.1, (v) => `${v}°`);
slider(values, "low", "Today low", -30, 45, 0.1, (v) => `${v}°`);
segmented(values, "round", [[true, "Whole degrees"], [false, "One decimal"]]);
field(values, "secondary", "Secondary info", `<select>
  <option value="">High / low</option><option value="humidity">Humidity</option>
  <option value="pressure">Pressure</option><option value="wind_speed">Wind speed</option>
  <option value="uv_index">UV index</option></select>`, (el) => el.value);

// Weather details
const details = group("Wind, air, sky");
slider(details, "wind", "Wind speed", 0, 120, 0.5, (v) => `${v} km/h`);
slider(details, "bearing", "Wind from", 0, 359, 1, (v) => `${v}°`);
slider(details, "humidity", "Humidity", 0, 100, 1, (v) => `${v}%`);
slider(details, "visibility", "Visibility", 0, 20, 0.1, (v) => `${v} km`);
slider(details, "pressure", "Pressure", 960, 1050, 0.5, (v) => `${v}`);
slider(details, "uv", "UV index", 0, 11, 1);

// Text and language
const text = group("Text");
field(text, "location", "Location", `<input type="text" value="${state.location}">`, (el) => el.value);
field(text, "language", "Language", `<select>
  <option value="en">English</option><option value="uk">Українська</option><option value="ja">日本語</option>
  <option value="zh-Hant">繁體中文</option><option value="ar">العربية</option><option value="he">עברית</option>
  <option value="hi">हिन्दी</option></select>`, (el) => el.value);
segmented(text, "tap", [["details", "Tap: details"], ["more-info", "more-info"], ["none", "none"]]);
