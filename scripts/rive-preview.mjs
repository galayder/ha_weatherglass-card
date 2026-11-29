// Opens the weather animation in the Rive previewer with live data from Home
// Assistant (weather entity, sun, forecasts, language), computed by the card's
// own code so the preview matches the real card.
//
//   npm run rive:preview                       # the card, first weather.* entity
//   npm run rive:preview -- --details          # the details dialog artboard
//   npm run rive:preview -- weather.other      # another weather entity
//   npm run rive:preview -- --place "Tromsø"   # real weather for a place (MET Norway + Open-Meteo)
//
// With --place, typing `place <city>` in this terminal reopens the preview
// with that place's weather (`places <city>` lists the matches; `place 2
// <city>` picks the 2nd).
//
// Without --place it reads HA_URL and HA_TOKEN from .env.local. Without them
// it opens the previewer with the file's built-in sample data.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Vite 8 (used below to load the card's TypeScript) needs Node 20.19+.
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 20 || (major === 20 && minor < 19)) {
  console.error(`rive:preview needs Node 20.19 or newer (you have ${process.version}). Run \`nvm use\` first.`);
  process.exit(1);
}
const { createServer } = await import("vite");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
loadEnvFile(resolve(ROOT, ".env.local"));
const PROJECT = resolve(ROOT, "rives/source/weather");
/** Weather state names, for when there are no HA translations (--place). */
const ENGLISH_STATES = {
  "clear-night": "Clear, night", cloudy: "Cloudy", exceptional: "Exceptional", fog: "Fog", hail: "Hail",
  lightning: "Lightning", "lightning-rainy": "Lightning, rainy", partlycloudy: "Partly cloudy", pouring: "Pouring",
  rainy: "Rainy", snowy: "Snowy", "snowy-rainy": "Snowy, rainy", sunny: "Sunny", windy: "Windy", "windy-variant": "Windy",
};

const args = process.argv.slice(2);
const details = args.includes("--details");
const wantedEntity = args.find((a) => a.startsWith("weather."));
const placeAt = args.indexOf("--place");
let place = placeAt >= 0 ? args[placeAt + 1] : undefined;
let placePick = 0;

let child;
let watching;
/** What the window's Location line says: the place shown, set by placeData. */
let shown = "";
// Where the open window writes its data when asked (see watchLocation).
const DUMP = resolve(tmpdir(), `rive-preview-${process.pid}.json`);

// The card preview's data reaches the window through a file in the Rive
// project: preview_feed.luau, which the Preview artboard's feed.luau applies
// when the scene starts. The previewer reloads the scene whenever a project
// file is saved, so rewriting the feed updates the open window in place
// (its own way of taking data, --data, only works at launch).
const FEED = resolve(PROJECT, "preview_feed.luau");
const WRITTEN_MARK = "-- Written by scripts/rive-preview.mjs";
// The file as the repo has it (if an earlier run died before putting it back, a plain empty list).
const EMPTY_FEED = existsSync(FEED) && !readFileSync(FEED, "utf8").startsWith(WRITTEN_MARK)
  ? readFileSync(FEED, "utf8")
  : "-- What the dev-only Preview artboard shows; see feed.luau.\nreturn {} :: { { string } }\n";
let feedWritten = false;
const restoreFeed = () => {
  if (feedWritten) writeFileSync(FEED, EMPTY_FEED);
  feedWritten = false;
};
let kinds;
/** Each Preview view model property's type, by path ("weather/condition" → "enum"), from a headless data dump. */
function propertyKinds() {
  if (kinds) return kinds;
  kinds = new Map();
  const out = resolve(tmpdir(), `rive-preview-kinds-${process.pid}.json`);
  spawnSync("rive", [".", "--artboard=Preview", `--data-dump=${out}`], { cwd: PROJECT, stdio: "ignore" });
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    if (typeof node.path === "string" && typeof node.type === "string") kinds.set(node.path, node.type);
    Object.values(node).forEach(walk);
  };
  try {
    walk(JSON.parse(readFileSync(out, "utf8")).viewModel);
  } finally {
    rmSync(out, { force: true });
  }
  if (!kinds.size) throw new Error("couldn't read the Preview artboard's view model");
  return kinds;
}
/** Writes [path, value] pairs as the feed the open window reloads. */
function writeFeed(pairs) {
  const known = propertyKinds();
  const quote = (text) => `"${String(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, "\\n")}"`;
  const rows = pairs.filter(([path]) => known.has(path)).map(([path, value]) => `    { ${quote(path)}, ${quote(known.get(path))}, ${quote(value)} },`);
  writeFileSync(FEED, `${WRITTEN_MARK} for the open preview; see feed.luau.\nreturn {\n${rows.join("\n")}\n} :: { { string } }\n`);
  feedWritten = true;
}

/** Shows the preview. `ready`: data already fetched; `notice`: a line to show instead of the place. */
async function launch(ready, notice) {
  const data = ready ?? await (place ? placeData(place, placePick) : liveData()).catch((err) => {
    console.warn(`rive:preview: no live data (${err.message}); showing sample data`);
    return [];
  });
  const pair = (d) => [d.slice(0, d.indexOf("=")), d.slice(d.indexOf("=") + 1)];
  // The card shows on the dev-only "Preview" artboard: the card with room
  // round it, on a backdrop you can switch (wallpaper / solid colours), and a
  // Location field. Its view model holds the card's as `weather`.
  const riveArgs = details ? [".", "--artboard=Details", ...data.map((d) => `--data=${d}`)] : [".", "--artboard=Preview"];
  const feed = [...data.map(pair).map(([path, value]) => [`weather/${path}`, value]),
    ["placeQuery", place ?? ""], ["placeStatus", notice ?? shown], ["weather/reveal", "1"]];
  if (process.env.PREVIEW_DRY_RUN) {
    // For checks: print what the preview would get instead of opening the window.
    console.log(JSON.stringify(details ? riveArgs : [...riveArgs, ...feed.map(([path, value]) => `--data=${path}=${value}`)]));
    process.exit(0);
  }
  if (!details) {
    writeFeed(feed);
    // An open window reloads itself on that save.
    if (child && child.exitCode === null) return watchLocation(child);
  }
  // The window runs on a pseudo-terminal (scripts/rive-pty.py) so it can be asked for its data.
  const mine = spawn("python3", [resolve(ROOT, "scripts/rive-pty.py"), PROJECT, ...riveArgs], { stdio: ["pipe", "pipe", "inherit"] });
  child = mine;
  mine.stdout.on("data", (chunk) => {
    // Everything the previewer says, except its answers to our polling.
    const lines = String(chunk).split(/\r?\n/).filter((line) => line.trim() && !line.includes(DUMP) && !/^\s*d\s/.test(line));
    if (lines.length) console.log(lines.join("\n"));
  });
  mine.stdin.on("error", () => {});
  mine.on("exit", (code) => {
    if (child === mine && !mine.replaced) {
      restoreFeed();
      process.exit(code ?? 0);
    }
  });
  if (!details) watchLocation(mine);
}

/**
 * The window's Location field: every moment, ask the window for its data and,
 * once Go or Enter has set placeGo, show what was typed (the window reloads
 * with it). After a reload placeGo is back at 0, which re-arms this.
 */
function watchLocation(mine) {
  clearInterval(watching);
  let armed = false;      // not until the window (re)loaded shows placeGo at 0
  let busy = false;
  rmSync(DUMP, { force: true });
  watching = setInterval(async () => {
    if (child !== mine || mine.exitCode !== null) return clearInterval(watching);
    if (busy) return;
    let go;
    let typed = "";
    try {
      const flat = JSON.stringify(JSON.parse(readFileSync(DUMP, "utf8")).viewModel);
      const value = (name) => JSON.parse(flat.match(new RegExp(`"name":\\s*"${name}".*?"value":\\s*("(?:[^"\\\\]|\\\\.)*"|[-\\d.]+)`))?.[1] ?? "null");
      go = value("placeGo");
      typed = String(value("placeQuery") ?? "").trim();
    } catch {
      // No dump yet, or half written: ask again.
    }
    mine.stdin.write(`d ${DUMP}\n`);
    if (go === 0) armed = true;
    if (go !== 1 || !armed) return;
    armed = false;
    busy = true;
    try {
      if (!typed) {
        await launch(undefined, "Type a town or city first");
      } else {
        try {
          const ready = await placeData(typed, 0);
          place = typed;
          placePick = 0;
          await launch(ready);
        } catch (err) {
          console.warn(`rive:preview: ${err.message}`);
          await launch(undefined, `Couldn't show “${typed}”: ${err.message}`);
        }
      }
    } finally {
      busy = false;
    }
  }, 600);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    restoreFeed();
    child?.kill("SIGTERM");
    process.exit(0);
  });
}
process.on("exit", () => {
  restoreFeed();
  rmSync(DUMP, { force: true });
});
await launch();

// `place <city>` / `place <n> <city>` reopens the preview for another place;
// `places <city>` lists the matches.
process.stdin.setEncoding("utf8");
let pendingLine = "";
process.stdin.on("data", async (chunk) => {
  pendingLine += chunk;
  let nl;
  while ((nl = pendingLine.indexOf("\n")) >= 0) {
    const line = pendingLine.slice(0, nl).trim();
    pendingLine = pendingLine.slice(nl + 1);
    const list = line.match(/^places\s+(.+)$/);
    if (list) {
      const found = await withLive((m) => m.searchPlaces(list[1]));
      found.forEach((p, k) => console.log(`  ${k + 1}. ${p.label}`));
      continue;
    }
    const pick = line.match(/^place\s+(?:(\d+)\s+)?(.+)$/);
    if (pick) {
      place = pick[2];
      placePick = pick[1] ? Number(pick[1]) - 1 : 0;
      if (details) {
        if (child) child.replaced = true;
        child?.kill("SIGTERM");
      }
      await launch();
    }
  }
});

// -----------------------------------------------------------------------------

async function liveData() {
  const { HA_URL, HA_TOKEN } = process.env;
  if (!HA_URL || !HA_TOKEN) throw new Error("HA_URL / HA_TOKEN not set in .env.local");
  const ha = await connect(HA_URL, HA_TOKEN);
  try {
    const states = Object.fromEntries((await ha.call({ type: "get_states" })).map((s) => [s.entity_id, s]));
    const config = await ha.call({ type: "get_config" });
    const entityId = wantedEntity ?? Object.keys(states).find((id) => id.startsWith("weather."));
    if (!entityId || !states[entityId]) throw new Error(`no weather entity${wantedEntity ? ` ${wantedEntity}` : ""}`);
    const language = config.language ?? "en";
    const { resources } = await ha.call({
      type: "frontend/get_translations",
      language,
      category: "entity_component",
      integration: ["weather", "sun"],
    });
    const daily = await ha.firstForecast(entityId, "daily");
    const hourly = details ? await ha.firstForecast(entityId, "hourly") : undefined;
    const hass = fakeHass(states, config, language, resources);

    // Load the card's TypeScript modules through Vite.
    const vite = await createServer({ root: ROOT, logLevel: "error", server: { middlewareMode: true }, appType: "custom" });
    try {
      if (details) {
        const { buildDetailsValues } = await vite.ssrLoadModule("/src/weather/details.ts");
        return detailsData(buildDetailsValues(hass, entityId, hourly ?? daily));
      }
      const hourlyForCard = await ha.firstForecast(entityId, "hourly");
      return fullCardData(vite, hass, entityId, daily, hourlyForCard);
    } finally {
      await vite.close();
    }
  } finally {
    ha.close();
  }
}

/** Loads dev/live.ts (MET Norway weather, Open-Meteo place search) through Vite. */
async function withLive(use) {
  const vite = await createServer({ root: ROOT, logLevel: "error", server: { middlewareMode: true }, appType: "custom" });
  try {
    return await use(await vite.ssrLoadModule("/dev/live.ts"), vite);
  } finally {
    await vite.close();
  }
}

/** Real weather for a place (MET Norway + Open-Meteo), through the card's own code. */
async function placeData(query, pick) {
  return withLive(async (live, vite) => {
    const found = await live.searchPlaces(query);
    if (!found.length) throw new Error(`no place called "${query}"`);
    const chosen = found[Math.min(pick, found.length - 1)];
    const w = await live.fetchWeather(chosen);
    const entityId = "weather.forecast_home";
    const hass = fakeHass(live.liveEntities(w, entityId), { time_zone: w.timeZone, latitude: chosen.latitude, longitude: chosen.longitude }, "en", {});
    const time = new Intl.DateTimeFormat("en", { timeZone: w.timeZone, hour: "numeric", minute: "2-digit" }).format(new Date());
    shown = `${chosen.label} · ${time} local`;
    console.log(`rive:preview: showing ${chosen.label} · ${time} local · ${w.condition}, ${w.temperature} °C, wind ${w.windSpeed} km/h (${w.source})`);
    // The best match is only a small town: probably a region was meant.
    if (chosen.population < 30000) {
      console.log(`  Not the place you meant? The search only knows towns and cities, not states or countries: try a city, e.g. \`place Los Angeles\`.`);
    }
    if (found.length > 1) console.log(`  (also: ${found.filter((p) => p !== chosen).map((p) => p.label).join("; ")} — \`place <n> ${query}\` to pick)`);
    if (details) {
      const { buildDetailsValues } = await vite.ssrLoadModule("/src/weather/details.ts");
      return detailsData(buildDetailsValues(hass, entityId, w.forecasts.hourly));
    }
    return fullCardData(vite, hass, entityId, w.forecasts.daily, w.forecasts.hourly);
  });
}

/**
 * Everything the card writes to the Weather view model, computed by the
 * card's own modules (as rive-weather-card.ts does).
 */
async function fullCardData(vite, hass, entityId, daily, hourly) {
  const { buildWeatherValues } = await vite.ssrLoadModule("/src/weather/values.ts");
  const { buildDetailsValues } = await vite.ssrLoadModule("/src/weather/details.ts");
  const { inkColors } = await vite.ssrLoadModule("/src/weather/ink.ts");
  const { rimStyle } = await vite.ssrLoadModule("/src/weather/rim-light.ts");
  const { pillLightDirections } = await vite.ssrLoadModule("/src/weather/pill-light.ts");
  const v = buildWeatherValues(hass, entityId, daily, { hourly });
  const t = buildDetailsValues(hass, entityId, hourly ?? daily);
  const hex = (n) => (n >>> 0).toString(16).toUpperCase().padStart(8, "0");
  const ink = inkColors({ darkness: v.textDarkness, tint: v.textTint });
  const illum = 0.5 - 0.5 * Math.cos(v.moonPhase * 2 * Math.PI);
  const rim = rimStyle(v.sunElevation, v.timeOfDay === "morning", illum);
  const clear = new Set(["sunny", "clearNight", "partlyCloudy", "windy", "windyVariant"]).has(v.condition);
  const dirs = pillLightDirections(400, 262, v.sunElevation <= -3 ? v.moonPath : v.sunPath, clear);
  return [
    ...cardData(v),
    `timeOfDay=${v.timeOfDay}`, `sunElevation=${v.sunElevation}`, `sunPath=${v.sunPath}`, `moonPath=${v.moonPath}`,
    `fogAmount=${v.fogAmount}`, "showDetails=true",
    `cloudCover=${v.cloudCover}`, `highCloud=${v.highCloud}`, `clearing=${v.clearing}`,
    `textColor=${hex(ink.text)}`, `textMuted=${hex(ink.muted)}`, `textHalo=${hex(ink.halo)}`,
    ...clockData(hass.locale.language, hass.config.time_zone),
    `windValue=${t.wind.value}`, `windBearing=${t.wind.bearing}`, `humidityValue=${t.humidity.value}`,
    `humidity=${t.humidity.level}`, `pressureValue=${t.pressure.value}`, `uvValue=${t.uv.value}`,
    `pillRimColor=${hex(rim.color)}`, `pillRimShade=${hex(rim.shade)}`, `pillRimBlur=${rim.blur}`,
    ...dirs.flatMap((d, i) => [`pill${i + 1}LightX=${d.x}`, `pill${i + 1}LightY=${d.y}`]),
    ...v.days.map((d, i) => `day${i + 1}/graph=${d.graph}`),
  ];
}

/**
 * A live clock for the preview window (which can't be updated from here):
 * the location's UTC offset, a pattern and localised names in the card's
 * format, which the file's glass script fills from the real time.
 */
function clockData(language, timeZone) {
  const options = { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone };
  const format = new Intl.DateTimeFormat(language, options);
  const now = new Date();
  const tokens = { weekday: "{w}", day: "{d}", month: "{M}", hour: "{h}", minute: "{m}", dayPeriod: "{p}" };
  const pattern = format.formatToParts(now).map((p) => tokens[p.type] ?? p.value).join("");
  const hour12 = format.resolvedOptions().hour12 ? 1 : 0;
  const names = (opts, dates) => dates.map((d) => new Intl.DateTimeFormat(language, { ...opts, timeZone: "UTC" }).format(d)).join("|");
  const weekdays = names({ weekday: "short" }, [...Array(7)].map((_, i) => new Date(Date.UTC(2023, 0, 1 + i, 12))));   // Sun..Sat
  const months = names({ month: "short" }, [...Array(12)].map((_, i) => new Date(Date.UTC(2023, i, 15, 12))));
  const periods = names({ hour: "numeric", hour12: true, hourCycle: "h12" }, [new Date(Date.UTC(2023, 0, 1, 9)), new Date(Date.UTC(2023, 0, 1, 21))])
    .split("|").map((t) => t.replace(/[\d\s\u202f]/g, "")).join("|");
  // The location's UTC offset now, in minutes.
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hour12: false, year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(now).map((p) => [p.type, p.value]));
  const local = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute);
  const offset = Math.round((local - Math.floor(now.getTime() / 60_000) * 60_000) / 60_000);
  return [`clockPattern=${pattern}`, `clockOffset=${offset}`, `clockNames=${weekdays};${months};${periods}`, `clockHour12=${hour12}`];
}

function cardData(v) {
  return [
    `condition=${v.condition}`, `isNight=${v.isNight}`, `conditionLabel=${v.conditionLabel}`,
    `location=${v.location}`, `dateTime=${v.dateTime}`, `temperature=${v.temperature}`, `highLow=${v.highLow}`,
    `windSpeed=${v.windSpeed}`, `moonPhase=${v.moonPhase}`, "showCurrent=true", "showForecast=true",
    ...slots("day", v.days),
  ];
}

function detailsData(v) {
  return [
    `condition=${v.condition}`, `isNight=${v.isNight}`, `conditionLabel=${v.conditionLabel}`,
    `location=${v.location}`, `temperature=${v.temperature}`, `windSpeed=${v.windSpeed}`, `moonPhase=${v.moonPhase}`,
    ...slots("hour", v.hours),
    `windLabel=${v.wind.label}`, `windValue=${v.wind.value}`, `windDirection=${v.wind.direction}`, `windBearing=${v.wind.bearing}`,
    `humidityLabel=${v.humidity.label}`, `humidityValue=${v.humidity.value}`, `humidity=${v.humidity.level}`,
    `pressureLabel=${v.pressure.label}`, `pressureValue=${v.pressure.value}`,
    `uvLabel=${v.uv.label}`, `uvValue=${v.uv.value}`,
    `sunriseLabel=${v.sun.sunriseLabel}`, `sunrise=${v.sun.sunrise}`,
    `sunsetLabel=${v.sun.sunsetLabel}`, `sunset=${v.sun.sunset}`, `sunProgress=${v.sun.progress}`,
  ];
}

function slots(prefix, list) {
  return list.flatMap((d, i) => {
    const p = `${prefix}${i + 1}`;
    return [`${p}/name=${d.name}`, `${p}/high=${d.high}`, `${p}/low=${d.low}`, `${p}/condition=${d.condition}`,
      `${p}/visible=${d.visible}`, `${p}/night=${d.night}`];
  });
}


/** Just enough of the frontend's `hass` for the card's value builders. */
function fakeHass(states, config, language, resources) {
  const t = (key) => resources[key];
  const units = { temperature: "temperature_unit", pressure: "pressure_unit", wind_speed: "wind_speed_unit",
    visibility: "visibility_unit", precipitation: "precipitation_unit", dew_point: "temperature_unit", apparent_temperature: "temperature_unit" };
  const percent = new Set(["humidity", "cloud_coverage"]);
  const number = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  return {
    states,
    locale: { language },
    config: { time_zone: config.time_zone, latitude: config.latitude, longitude: config.longitude },
    language,
    themes: { darkMode: true },
    connection: { subscribeMessage: async () => async () => undefined },
    callService: async () => undefined,
    formatEntityState: (e, state = e.state) => {
      const domain = e.entity_id.split(".")[0];
      return t(`component.${domain}.entity_component._.state.${state}`) ?? ENGLISH_STATES[state] ?? state;
    },
    formatEntityAttributeValue: (e, attribute, value = e.attributes[attribute]) => {
      const text = typeof value === "number" ? number.format(value) : String(value);
      if (percent.has(attribute)) return `${text}%`;
      const unit = units[attribute] ? e.attributes[units[attribute]] : undefined;
      return unit ? `${text} ${unit}` : text;
    },
    formatEntityAttributeName: (e, attribute) => {
      const domain = e.entity_id.split(".")[0];
      // Same fallback as the frontend: "next_rising" → "Next rising".
      return t(`component.${domain}.entity_component._.state_attributes.${attribute}.name`)
        ?? attribute.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
    },
  };
}

async function connect(url, token) {
  const ws = new WebSocket(`${url.replace(/^http/, "ws")}/api/websocket`);
  let id = 0;
  const pending = new Map();
  const events = new Map();
  await new Promise((resolveAuth, reject) => {
    ws.addEventListener("error", () => reject(new Error(`cannot connect to ${url}`)));
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data);
      if (m.type === "auth_required") ws.send(JSON.stringify({ type: "auth", access_token: token }));
      else if (m.type === "auth_ok") resolveAuth();
      else if (m.type === "auth_invalid") reject(new Error("HA rejected HA_TOKEN"));
      else if (m.type === "result" && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        m.success ? p.ok(m.result) : p.fail(new Error(m.error?.message ?? "call failed"));
      } else if (m.type === "event" && events.has(m.id)) events.get(m.id)(m.event);
    });
  });
  const send = (msg) => {
    const msgId = ++id;
    ws.send(JSON.stringify({ id: msgId, ...msg }));
    return msgId;
  };
  return {
    call: (msg) => new Promise((ok, fail) => pending.set(send(msg), { ok, fail })),
    /** First forecast event for an entity, or undefined if none arrives within 5 s. */
    firstForecast: (entity_id, forecast_type) =>
      new Promise((ok) => {
        const timer = setTimeout(() => ok(undefined), 5000);
        const msgId = send({ type: "weather/subscribe_forecast", entity_id, forecast_type });
        pending.set(msgId, { ok: () => undefined, fail: () => (clearTimeout(timer), ok(undefined)) });
        events.set(msgId, (event) => {
          clearTimeout(timer);
          ok(event.forecast ?? undefined);
        });
      }),
    close: () => ws.close(),
  };
}

/** Minimal KEY=value reader for .env.local (no dependency on Node's --env-file flags). */
function loadEnvFile(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}
