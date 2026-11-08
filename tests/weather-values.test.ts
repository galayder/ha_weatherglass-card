import { expect, test } from "vitest";
import { buildWeatherValues, toConditionValue } from "../src/weather/values";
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
    formatEntityAttributeValue: (e, _attr, v) => `${v ?? e.attributes.temperature} °C`,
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
  expect(v.days[0]).toEqual({ name: "Sun", high: "4°", low: "4°", condition: "cloudy", visible: true });
  expect(v.days[1]).toEqual({ name: "Mon", high: "7°", low: "-2°", condition: "sunny", visible: true });
  expect(v.days[2]).toEqual({ name: "", high: "", low: "", condition: "cloudy", visible: false });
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
  expect(buildWeatherValues(hass, "weather.forecast_home", [], "Київ 東京").location).toBe("Київ 東京");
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
