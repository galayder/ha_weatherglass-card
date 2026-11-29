import { describe, expect, test } from "vitest";
import { buildWeatherValues, lightElevation, toConditionValue } from "../src/weather/values";
import type { HassEntity, HomeAssistant } from "../src/types";

type StateInput = Record<string, { state: string; attributes: Record<string, unknown> }>;

function fakeHass(input: StateInput, language = "en"): HomeAssistant {
  const states: Record<string, HassEntity> = {};
  for (const [entity_id, s] of Object.entries(input)) {
    states[entity_id] = { entity_id, ...s, last_changed: "", last_updated: "" };
  }
  return {
    states,
    locale: { language },
    config: { time_zone: "Europe/Kiev" },
    language,
    themes: { darkMode: true },
    callService: async () => undefined,
    connection: { subscribeMessage: async () => async () => undefined },
    formatEntityState: (e, state) => {
      const s = state ?? e.state;
      return s.charAt(0).toUpperCase() + s.slice(1);
    },
    formatEntityAttributeValue: (e, attr, v) => `${v ?? e.attributes[attr]}${attr === "temperature" ? " °C" : attr === "humidity" ? " %" : ""}`,
  };
}

const states: StateInput = {
  "weather.forecast_home": {
    state: "cloudy",
    attributes: { temperature: 3.9, friendly_name: "Home", supported_features: 3 },
  },
  "sun.sun": { state: "below_horizon", attributes: {} },
};
const hass = fakeHass(states);

test("maps every HA condition", () => {
  expect(toConditionValue("clear-night")).toBe("clearNight");
  expect(toConditionValue("partlycloudy")).toBe("partlyCloudy");
  expect(toConditionValue("lightning-rainy")).toBe("lightningRainy");
  expect(toConditionValue("snowy-rainy")).toBe("snowyRainy");
  expect(toConditionValue("windy-variant")).toBe("windyVariant");
  expect(toConditionValue("sunny")).toBe("sunny");
  expect(toConditionValue("exceptional")).toBe("exceptional");
  expect(toConditionValue("unavailable")).toBe("cloudy");
  expect(toConditionValue(undefined)).toBe("cloudy");
});

test("current values match the built-in card", () => {
  const v = buildWeatherValues(hass, "weather.forecast_home", [
    { datetime: "2026-11-08T11:00:00+00:00", condition: "cloudy", temperature: 3.9, templow: 3.7 },
  ]);
  expect(v.condition).toBe("cloudy");
  expect(v.conditionLabel).toBe("Cloudy");
  expect(v.location).toBe("Home");
  expect(v.temperature).toBe("4 °C");
  expect(v.highLow).toBe("4 °C / 4 °C");
  expect(v.isNight).toBe(true);
});

test("forecast days are localised and padded to five", () => {
  const v = buildWeatherValues(hass, "weather.forecast_home", [
    { datetime: "2026-11-08T11:00:00+00:00", condition: "cloudy", temperature: 3.9, templow: 3.7 },
    { datetime: "2026-11-09T11:00:00+00:00", condition: "sunny", temperature: 7.3, templow: -2 },
  ]);
  expect(v.days).toHaveLength(5);
  expect(v.days[0]).toEqual({ name: "Sun", high: "4°", low: "4°", condition: "cloudy", visible: true, night: false, graph: 0 });
  expect(v.days[1]).toEqual({ name: "Mon", high: "7°", low: "-2°", condition: "sunny", visible: true, night: false, graph: 1 });
  expect(v.days[2]).toEqual({ name: "", high: "", low: "", condition: "cloudy", visible: false, night: false, graph: -1 });
});

test("day names follow the HA language", () => {
  const v = buildWeatherValues(fakeHass(states, "uk"), "weather.forecast_home", [
    { datetime: "2026-11-08T11:00:00+00:00", temperature: 1, templow: 0 },
  ]);
  expect(v.days[0].name).toBe(
    new Intl.DateTimeFormat("uk", { weekday: "short", timeZone: "Europe/Kiev" }).format(
      new Date("2026-11-08T11:00:00+00:00"),
    ),
  );
});

test("name override replaces location", () => {
  expect(buildWeatherValues(hass, "weather.forecast_home", [], { name: "Київ 東京" }).location).toBe("Київ 東京");
});

test("isNight is false without sun.sun unless clear-night", () => {
  const noSun = (state: string) =>
    fakeHass({ "weather.forecast_home": { state, attributes: { temperature: 1 } } });
  expect(buildWeatherValues(noSun("cloudy"), "weather.forecast_home", undefined).isNight).toBe(false);
  expect(buildWeatherValues(noSun("clear-night"), "weather.forecast_home", undefined).isNight).toBe(true);
});

// Review Focus 1
test("unavailable entity does not throw", () => {
  const v = buildWeatherValues(
    fakeHass({ "weather.forecast_home": { state: "unavailable", attributes: {} } }),
    "weather.forecast_home",
    undefined,
  );
  expect(v).toMatchObject({ condition: "cloudy", conditionLabel: "Unavailable", temperature: "", highLow: "" });
});

test("missing entity does not throw", () => {
  expect(buildWeatherValues(fakeHass({}), "weather.nope", undefined)).toMatchObject({
    conditionLabel: "",
    location: "",
    temperature: "",
  });
});

// Review Focus 2
test("no forecast yet hides all days", () => {
  expect(buildWeatherValues(hass, "weather.forecast_home", undefined).days.every((d) => !d.visible)).toBe(true);
});

// Final review #2: HA formats an undefined value as the entity's current temperature,
// so a missing high/low must not be passed to the formatter.
test("missing forecast low or high is not replaced by the current temperature", () => {
  // current 3.9; forecast high 12, no low
  expect(buildWeatherValues(hass, "weather.forecast_home", [{ datetime: "2026-11-08T11:00:00+00:00", temperature: 12 }]).highLow).toBe("12 °C");
  expect(buildWeatherValues(hass, "weather.forecast_home", [{ datetime: "2026-11-08T11:00:00+00:00", templow: -1 }]).highLow).toBe("-1 °C");
  expect(buildWeatherValues(hass, "weather.forecast_home", [{ datetime: "2026-11-08T11:00:00+00:00" }]).highLow).toBe("");
});

// User request: no decimals anywhere.
test("temperatures are rounded to whole degrees without a negative zero", () => {
  const v = buildWeatherValues(hass, "weather.forecast_home", [
    { datetime: "2026-11-08T11:00:00+00:00", temperature: 7.5, templow: -0.4 },
  ]);
  expect(v.days[0].high).toBe("8°");
  expect(v.days[0].low).toBe("0°");
  expect(v.highLow).toBe("8 °C / 0 °C");
});

// Cloud speed follows wind; moon icon follows the lunar phase.
const withAttrs = (attributes: Record<string, unknown>, latitude?: number) => {
  const h = fakeHass({ "weather.forecast_home": { state: "cloudy", attributes: { temperature: 4, ...attributes } } });
  if (latitude !== undefined) h.config.latitude = latitude;
  return h;
};

test("wind speed is converted to km/h", () => {
  const kmh = (a: Record<string, unknown>) => buildWeatherValues(withAttrs(a), "weather.forecast_home", undefined).windSpeed;
  expect(kmh({ wind_speed: 7.2, wind_speed_unit: "km/h" })).toBeCloseTo(7.2);
  expect(kmh({ wind_speed: 2, wind_speed_unit: "m/s" })).toBeCloseTo(7.2);
  expect(kmh({ wind_speed: 10, wind_speed_unit: "mph" })).toBeCloseTo(16.09, 1);
  expect(kmh({ wind_speed: 10, wind_speed_unit: "kn" })).toBeCloseTo(18.52, 1);
  expect(kmh({ wind_speed: 10, wind_speed_unit: "ft/s" })).toBeCloseTo(10.97, 1);
});

test("unknown wind speed is -1", () => {
  const kmh = (a: Record<string, unknown>) => buildWeatherValues(withAttrs(a), "weather.forecast_home", undefined).windSpeed;
  expect(kmh({})).toBe(-1);
  expect(kmh({ wind_speed: 5, wind_speed_unit: "furlongs" })).toBe(-1);
});

test("moon phase is mirrored in the southern hemisphere", () => {
  const now = new Date("2024-01-18T03:53:00Z"); // first quarter
  const north = buildWeatherValues(withAttrs({}, 50), "weather.forecast_home", undefined, { now }).moonPhase;
  const south = buildWeatherValues(withAttrs({}, -33), "weather.forecast_home", undefined, { now }).moonPhase;
  expect(north).toBeCloseTo(0.25, 1);
  expect(south).toBeCloseTo(0.75, 1);
});

// Options of HA's Weather forecast card.
test("round_temperature off keeps one decimal", () => {
  const v = buildWeatherValues(hass, "weather.forecast_home", [
    { datetime: "2026-11-08T11:00:00+00:00", temperature: 3.94, templow: -0.4 },
  ], { roundTemperature: false });
  expect(v.temperature).toBe("3.9 °C");
  expect(v.highLow).toBe("3.9 °C / -0.4 °C");
  expect(v.days[0]).toMatchObject({ high: "3.9°", low: "-0.4°" });
});

test("hourly forecast shows hours instead of weekdays", () => {
  const v = buildWeatherValues(hass, "weather.forecast_home", [
    { datetime: "2026-11-08T12:00:00+00:00", temperature: 4 },
  ], { forecastType: "hourly" });
  expect(v.days[0].name).toBe(new Intl.DateTimeFormat("en", { hour: "numeric", timeZone: "Europe/Kiev" }).format(new Date("2026-11-08T12:00:00+00:00")));
  expect(v.days[0].low).toBe("");
});

test("hourly forecast does not use the first hour as today's high/low", () => {
  const v = buildWeatherValues(hass, "weather.forecast_home", [
    { datetime: "2026-11-08T12:00:00+00:00", temperature: 9, templow: 1 },
  ], { forecastType: "hourly" });
  expect(v.highLow).toBe("");
});

test("secondary info attribute replaces the high/low line", () => {
  const h = fakeHass({ "weather.forecast_home": { state: "cloudy", attributes: { temperature: 4, humidity: 85 } } });
  const v = buildWeatherValues(h, "weather.forecast_home", [
    { datetime: "2026-11-08T11:00:00+00:00", temperature: 7, templow: 2 },
  ], { secondaryAttribute: "humidity" });
  expect(v.highLow).toBe("85 %");
});

test("missing secondary attribute shows nothing rather than a stray unit", () => {
  const v = buildWeatherValues(hass, "weather.forecast_home", [], { secondaryAttribute: "ozone" });
  expect(v.highLow).toBe("");
});

// Forecast slots know whether they are at night, so their icons show the moon.
test("twice daily slots use is_daytime", () => {
  const v = buildWeatherValues(hass, "weather.forecast_home", [
    { datetime: "2026-11-09T06:00:00+00:00", condition: "partlycloudy", temperature: 7, is_daytime: true },
    { datetime: "2026-11-09T18:00:00+00:00", condition: "partlycloudy", temperature: 2, is_daytime: false },
  ], { forecastType: "twice_daily" });
  expect(v.days.slice(0, 2).map((d) => d.night)).toEqual([false, true]);
});

test("hourly slots are night between sunset and sunrise", () => {
  const h = fakeHass({
    "weather.forecast_home": { state: "partlycloudy", attributes: { temperature: 3 } },
    "sun.sun": { state: "below_horizon", attributes: { next_rising: "2026-11-10T05:02:00+00:00", next_setting: "2026-11-10T14:19:00+00:00" } },
  });
  const at = (iso: string) => ({ datetime: iso, condition: "partlycloudy", temperature: 3 });
  const v = buildWeatherValues(h, "weather.forecast_home", [
    at("2026-11-09T23:00:00+00:00"), // night
    at("2026-11-10T04:00:00+00:00"), // night (before sunrise)
    at("2026-11-10T09:00:00+00:00"), // day
    at("2026-11-10T15:00:00+00:00"), // night (after sunset)
    at("2026-11-11T10:00:00+00:00"), // day, next day
  ], { forecastType: "hourly" });
  expect(v.days.map((d) => d.night)).toEqual([true, true, false, true, false]);
});

// Time of day from sun.sun: morning / evening around sunrise and sunset
// (sun under 12° up, or in civil twilight down to -6°), night below that.
test("time of day follows the sun's elevation and direction", () => {
  const at = (state: string, elevation: number, rising: boolean) =>
    buildWeatherValues(
      fakeHass({
        "weather.forecast_home": { state: "partlycloudy", attributes: { temperature: 3 } },
        "sun.sun": { state, attributes: { elevation, rising } },
      }),
      "weather.forecast_home",
      undefined,
    );
  expect(at("above_horizon", 5, true).timeOfDay).toBe("morning");
  expect(at("above_horizon", 5, false).timeOfDay).toBe("evening");
  expect(at("above_horizon", 30, true).timeOfDay).toBe("day");
  expect(at("below_horizon", -3, true).timeOfDay).toBe("morning");
  expect(at("below_horizon", -3, false).timeOfDay).toBe("evening");
  expect(at("below_horizon", -12, true).timeOfDay).toBe("night");
  expect(at("below_horizon", -12, true).isNight).toBe(true);
  expect(at("below_horizon", -3, true).isNight).toBe(false);
});

test("time of day without sun.sun: day, or night for clear-night", () => {
  const noSun = (state: string) => fakeHass({ "weather.forecast_home": { state, attributes: { temperature: 1 } } });
  expect(buildWeatherValues(noSun("cloudy"), "weather.forecast_home", undefined).timeOfDay).toBe("day");
  expect(buildWeatherValues(noSun("clear-night"), "weather.forecast_home", undefined).timeOfDay).toBe("night");
});

// The scene draws the sun / moon at a height from the sun's real elevation.
test("sun elevation comes from sun.sun, with a sensible default", () => {
  const withSun = (attributes: Record<string, unknown>, state = "above_horizon") =>
    buildWeatherValues(fakeHass({
      "weather.forecast_home": { state: "sunny", attributes: { temperature: 3 } },
      "sun.sun": { state, attributes },
    }), "weather.forecast_home", undefined).sunElevation;
  expect(withSun({ elevation: 23.4 })).toBeCloseTo(23.4);
  expect(withSun({}, "above_horizon")).toBe(45);
  expect(withSun({}, "below_horizon")).toBe(-30);
  expect(buildWeatherValues(fakeHass({ "weather.forecast_home": { state: "sunny", attributes: {} } }), "weather.forecast_home", undefined).sunElevation).toBe(45);
});

// The sun travels an arc across the card from sunrise to sunset; outside its
// span it sits just past the arc's ends.
test("the sun's path follows sunrise and sunset", () => {
  const H = 3_600_000;
  const now = new Date("2026-06-01T12:00:00Z");
  const at = (hours: number) => new Date(now.getTime() + hours * H).toISOString();
  const paths = (state: string, rising: number, setting: number) => {
    const v = buildWeatherValues(fakeHass({
      "weather.forecast_home": { state: "sunny", attributes: { temperature: 3 } },
      "sun.sun": { state, attributes: { next_rising: at(rising), next_setting: at(setting) } },
    }), "weather.forecast_home", undefined, { now });
    return [v.sunPath, v.moonPath];
  };
  // Up since 06:00, sets at 18:00: noon is the top of the arc.
  const [noonSun] = paths("above_horizon", 18, 6);
  expect(noonSun).toBeCloseTo(0.5);
  // Set four hours ago: just past the end of its arc.
  const [eveSun] = paths("below_horizon", 8, 20);
  expect(eveSun).toBeGreaterThan(1);
  // Rises in an hour: the sun waits just before the start of the arc.
  const [dawnSun] = paths("below_horizon", 1, 13);
  expect(dawnSun).toBeLessThan(0);
  expect(dawnSun).toBeGreaterThan(-0.3);
  // Without sun.sun: the sun at the top by day.
  const noSun = buildWeatherValues(fakeHass({ "weather.forecast_home": { state: "sunny", attributes: {} } }), "weather.forecast_home", undefined);
  expect(noSun.sunPath).toBe(0.5);
});

// The forecast graph places each slot by its temperature among the visible slots.
test("forecast graph heights span the coldest to the warmest slot", () => {
  const hass = fakeHass({ "weather.forecast_home": { state: "sunny", attributes: { temperature: 3 } } });
  const items = [7, 10, 9, 5, 4].map((temperature, i) => ({ datetime: `2026-06-0${i + 1}T12:00:00Z`, condition: "sunny", temperature }));
  const heights = buildWeatherValues(hass, "weather.forecast_home", items).days.map((d) => d.graph);
  expect(heights[1]).toBe(1);
  expect(heights[4]).toBe(0);
  expect(heights[0]).toBeCloseTo(0.5);
  const missing = buildWeatherValues(hass, "weather.forecast_home", items.slice(0, 2)).days.map((d) => d.graph);
  expect(missing.slice(2)).toEqual([-1, -1, -1]);
  const flat = buildWeatherValues(hass, "weather.forecast_home", items.map((i) => ({ ...i, temperature: 4 }))).days;
  expect(flat[0].graph).toBe(0.5);
});

// Text is dark only where the background behind it is bright enough.
test("text colour follows the background's luminance", () => {
  const sky = (state: string, elevation: number, attributes: Record<string, unknown> = {}) => buildWeatherValues(fakeHass({
    "weather.forecast_home": { state, attributes: { temperature: 3, ...attributes } },
    "sun.sun": { state: elevation > 0 ? "above_horizon" : "below_horizon", attributes: { elevation } },
  }), "weather.forecast_home", undefined).textDarkness;
  expect(sky("cloudy", 40)).toBe(1);        // bright grey day
  expect(sky("fog", 40)).toBe(1);
  expect(sky("sunny", -3)).toBe(0);         // blue hour
  expect(sky("lightning", 40)).toBe(0);     // dark storm clouds
  expect(sky("windy", 40)).toBe(1);
  expect(sky("snowy", 40)).toBe(1);         // a bright snow sky
  expect(sky("snowy", -20)).toBe(0);        // dim at night
  expect(sky("pouring", 40)).toBe(0);
  expect(sky("clear-night", -20)).toBe(0);
  // Low visibility brightens the background like fog does.
  expect(sky("rainy", 5, { visibility: 0.5, visibility_unit: "km" })).toBe(1);
});

// Fog can come with any condition: low visibility adds it, the "fog"
// condition is full fog.
test("fog amount comes from the fog condition or from low visibility", () => {
  const fog = (state: string, attributes: Record<string, unknown> = {}) =>
    buildWeatherValues(fakeHass({ "weather.forecast_home": { state, attributes: { temperature: 3, ...attributes } } }),
      "weather.forecast_home", undefined).fogAmount;
  expect(fog("fog")).toBe(1);
  expect(fog("cloudy")).toBe(0);
  expect(fog("cloudy", { visibility: 0.4, visibility_unit: "km" })).toBe(1);
  const mist = fog("rainy", { visibility: 3, visibility_unit: "km" });
  expect(mist).toBeGreaterThan(0.2);
  expect(mist).toBeLessThan(0.8);
  expect(fog("cloudy", { visibility: 12, visibility_unit: "km" })).toBe(0);
  // Miles are converted: 0.5 mi ≈ 0.8 km is fog.
  expect(fog("cloudy", { visibility: 0.5, visibility_unit: "mi" })).toBe(1);
});

// The time and date line under the location, in HA's language and time zone.
test("local time and date in the location's time zone and language", () => {
  const now = new Date("2026-11-12T17:05:00Z");
  const make = (language: string, time_zone: string) => {
    const hass = fakeHass({ "weather.forecast_home": { state: "sunny", attributes: { temperature: 3 } } });
    hass.language = language;
    hass.locale = { language };
    hass.config = { ...hass.config, time_zone };
    return buildWeatherValues(hass, "weather.forecast_home", undefined, { now }).dateTime;
  };
  const kyiv = make("en", "Europe/Kyiv");
  expect(kyiv).toMatch(/7:05/);
  expect(kyiv).toMatch(/Thu/);
  expect(kyiv).toMatch(/Nov/);
  expect(make("uk", "Europe/Kyiv")).toMatch(/19:05/);
  expect(make("en", "America/Los_Angeles")).toMatch(/9:05/);
});

// The sky's real cloud amount, height and clearing drive how sunset light
// reaches the clouds.
describe("sky light data", () => {
  const entity = (attributes: Record<string, unknown>, state = "cloudy") =>
    fakeHass({ "weather.forecast_home": { state, attributes: { temperature: 3, ...attributes } } });

  test("cloud cover comes from cloud_coverage, unknown without it", () => {
    expect(buildWeatherValues(entity({ cloud_coverage: 87 }), "weather.forecast_home", undefined).cloudCover).toBeCloseTo(0.87);
    expect(buildWeatherValues(entity({}), "weather.forecast_home", undefined).cloudCover).toBe(-1);
  });

  test("high cloud is the share of high and mid cloud that low cloud doesn't hide", () => {
    const high = buildWeatherValues(entity({ cloud_coverage: 95, cloud_coverage_low: 5, cloud_coverage_mid: 30, cloud_coverage_high: 90 }),
      "weather.forecast_home", undefined).highCloud;
    const low = buildWeatherValues(entity({ cloud_coverage: 95, cloud_coverage_low: 95, cloud_coverage_mid: 10, cloud_coverage_high: 0 }),
      "weather.forecast_home", undefined).highCloud;
    expect(high).toBeGreaterThan(0.6);
    expect(low).toBeLessThan(0.1);
    expect(buildWeatherValues(entity({ cloud_coverage: 95 }), "weather.forecast_home", undefined).highCloud).toBe(-1);
  });

  test("clearing: the hourly forecast thins out soon", () => {
    const now = new Date("2026-11-13T15:00:00Z");
    const hour = (h: number, extra: Record<string, unknown>) => ({ datetime: new Date(now.getTime() + h * 3_600_000).toISOString(), ...extra });
    const clearing = (attributes: Record<string, unknown>, hourly: Record<string, unknown>[]) =>
      buildWeatherValues(entity(attributes), "weather.forecast_home", undefined, { now, hourly: hourly as never }).clearing;
    // By cover: 95 % now, 30 % in two hours.
    expect(clearing({ cloud_coverage: 95 }, [hour(1, { cloud_coverage: 80 }), hour(2, { cloud_coverage: 30 })])).toBeGreaterThan(0.5);
    // Staying overcast.
    expect(clearing({ cloud_coverage: 95 }, [hour(1, { cloud_coverage: 95 }), hour(2, { cloud_coverage: 98 })])).toBe(0);
    // By condition when there's no cover: sunny next.
    expect(clearing({}, [hour(1, { condition: "partlycloudy" }), hour(2, { condition: "sunny" })])).toBeGreaterThan(0.3);
    expect(clearing({}, [])).toBe(0);
  });
});

test("sky light: a solid mid deck hides the high cloud above it; only an imminent clearing counts", () => {
  const now = new Date("2026-11-13T16:30:00Z");
  const hour = (h: number, cover: number) => ({ datetime: new Date(now.getTime() + h * 3_600_000).toISOString(), cloud_coverage: cover });
  const v = buildWeatherValues(fakeHass({ "weather.forecast_home": { state: "cloudy", attributes: {
    temperature: 3, cloud_coverage: 100, cloud_coverage_low: 21, cloud_coverage_mid: 100, cloud_coverage_high: 79 } } }),
  "weather.forecast_home", undefined, { now, hourly: [hour(0.5, 100), hour(1.5, 98), hour(2.5, 76), hour(3.5, 3)] as never });
  expect(v.highCloud).toBeLessThan(0.25);   // Poliana, 13 Nov: a grey altostratus sunset
  expect(v.clearing).toBeLessThan(0.3);     // it clears, but not for a few hours
});

describe("overcast dims the light", () => {
  test("a thick overcast at dusk lights the sky like a lower sun", () => {
    expect(lightElevation(-6.3, "cloudy", 1)).toBeCloseTo(-10.8);
    expect(lightElevation(-6.3, "pouring", 1)).toBeLessThan(-11);
  });
  test("scattered cloud and clear skies are not dimmed", () => {
    expect(lightElevation(-6.3, "partlyCloudy", 0.4)).toBe(-6.3);
    expect(lightElevation(-6.3, "sunny", -1)).toBe(-6.3);
  });
  test("the condition's typical cover stands in for a missing one", () => {
    expect(lightElevation(-6.3, "cloudy", -1)).toBeCloseTo(-10.8);
  });
  test("no shift in full daylight", () => {
    expect(lightElevation(40, "cloudy", 1)).toBe(40);
    expect(lightElevation(8, "cloudy", 1)).toBeLessThan(8);
  });
});

// The moon runs the sun's course later by its phase: a young crescent follows
// the sun down in the evening, a full moon rises as the sun sets.
describe("the moon's path follows its phase", () => {
  const moonAt = (now: string, rising: string, setting: string) => buildWeatherValues(fakeHass({
    "weather.forecast_home": { state: "clear-night", attributes: { temperature: 20 } },
    "sun.sun": { state: "below_horizon", attributes: { next_rising: rising, next_setting: setting } },
  }), "weather.forecast_home", undefined, { now: new Date(now) }).moonPath;
  test("a waxing crescent is low in the west after dusk", () => {
    // Tel Aviv, 13 Nov 2026, 18:52: an 18 % crescent setting at 19:42.
    const p = moonAt("2026-11-13T16:52:00Z", "2026-11-14T04:13:00Z", "2026-11-14T14:43:00Z");
    expect(p).toBeGreaterThan(0.8);
    expect(p).toBeLessThan(1);
  });
  test("a full moon rises around sunset", () => {
    // 24 Nov 2026 is full moon; an hour after sunset it is just up in the east.
    const p = moonAt("2026-11-24T15:45:00Z", "2026-11-25T04:22:00Z", "2026-11-25T14:39:00Z");
    expect(p).toBeGreaterThan(-0.05);
    expect(p).toBeLessThan(0.3);
  });
});

// With the place known, the moon's path comes from its real rising and setting.
describe("the moon's real path at a place", () => {
  const at = (now: string, latitude: number, longitude: number) => {
    const hass = fakeHass({
      "weather.forecast_home": { state: "clear-night", attributes: { temperature: 20 } },
      "sun.sun": { state: "below_horizon", attributes: { next_rising: "2026-11-14T04:13:00Z", next_setting: "2026-11-14T14:43:00Z" } },
    });
    hass.config.latitude = latitude;
    hass.config.longitude = longitude;
    return buildWeatherValues(hass, "weather.forecast_home", undefined, { now: new Date(now) });
  };
  test("Tel Aviv, 13 Nov 2026, 18:52: a crescent 50 minutes from setting", () => {
    const v = at("2026-11-13T16:52:00Z", 32.08, 34.78);
    expect(v.moonPath).toBeGreaterThan(0.85);
    expect(v.moonPath).toBeLessThan(1);
    expect(v.moonPhase).toBeGreaterThan(0.1);
    expect(v.moonPhase).toBeLessThan(0.17);
  });
  test("Poliana, 28 Nov 2026, 17:15: the moon has not risen yet", () => {
    expect(at("2026-11-28T15:15:00Z", 48.62, 22.97).moonPath).toBeLessThan(0);
  });
  test("Poliana, 28 Nov 2026, 23:00: up, a couple of hours after rising", () => {
    const v = at("2026-11-28T21:00:00Z", 48.62, 22.97);
    expect(v.moonPath).toBeGreaterThan(0.05);
    expect(v.moonPath).toBeLessThan(0.4);
  });
});
