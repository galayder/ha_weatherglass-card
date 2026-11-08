import { expect, test } from "vitest";
import { buildDetailsValues, compassPoint } from "../src/weather/details";
import type { HassEntity, HomeAssistant } from "../src/types";

function hassWith(weatherAttrs: Record<string, unknown>, sun?: { state: string; attributes: Record<string, unknown> }): HomeAssistant {
  const entity = (entity_id: string, state: string, attributes: Record<string, unknown>): HassEntity =>
    ({ entity_id, state, attributes, last_changed: "", last_updated: "" });
  const states: Record<string, HassEntity> = {
    "weather.home": entity("weather.home", "cloudy", { temperature: 3.7, friendly_name: "Home", ...weatherAttrs }),
  };
  if (sun) states["sun.sun"] = entity("sun.sun", sun.state, sun.attributes);
  return {
    states,
    locale: { language: "en" },
    config: { time_zone: "UTC", latitude: 50 },
    language: "en",
    themes: { darkMode: true },
    callService: async () => undefined,
    connection: { subscribeMessage: async () => async () => undefined },
    formatEntityState: (e) => e.state,
    formatEntityAttributeValue: (e, attr, v) => `${v ?? e.attributes[attr]} ${String(e.attributes[`${attr}_unit`] ?? "u")}`,
    formatEntityAttributeName: (_e, attr) => `Name(${attr})`,
  };
}

test("compass points", () => {
  expect(compassPoint(0)).toBe("N");
  expect(compassPoint(44)).toBe("NE");
  expect(compassPoint(282.8)).toBe("WNW");
  expect(compassPoint(272)).toBe("W");
  expect(compassPoint(350)).toBe("N");
});

test("tiles use HA formatting and attribute names", () => {
  const v = buildDetailsValues(hassWith({ humidity: 85, pressure: 1029.5, pressure_unit: "hPa", wind_speed: 7.2, wind_speed_unit: "km/h", wind_bearing: 282.8, uv_index: 0 }), "weather.home", undefined);
  expect(v.wind).toMatchObject({ label: "Name(wind_speed)", value: "7.2 km/h", direction: "WNW", bearing: 282.8 });
  expect(v.humidity).toMatchObject({ label: "Name(humidity)", value: "85 u", level: 85 });
  expect(v.pressure).toMatchObject({ label: "Name(pressure)", value: "1029.5 hPa" });
  expect(v.uv).toMatchObject({ label: "Name(uv_index)", value: "0 u" });
});

test("missing attributes show a dash and hide their visuals", () => {
  const v = buildDetailsValues(hassWith({}), "weather.home", undefined);
  expect(v.wind).toMatchObject({ value: "—", direction: "", bearing: -1 });
  expect(v.humidity).toMatchObject({ value: "—", level: -1 });
  expect(v.pressure.value).toBe("—");
  expect(v.uv.value).toBe("—");
});

test("sun times and progress through the day", () => {
  const sun = {
    state: "above_horizon",
    attributes: { next_rising: "2026-11-10T05:02:00+00:00", next_setting: "2026-11-09T14:20:00+00:00" },
  };
  const now = new Date("2026-11-09T09:41:00Z"); // halfway between 05:02 and 14:20
  const v = buildDetailsValues(hassWith({}, sun), "weather.home", undefined, { now });
  expect(v.sun.progress).toBeCloseTo(0.5, 1);
  expect(v.sun.sunrise).toBe(new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(new Date("2026-11-10T05:02:00Z")));
  expect(v.sun.sunset).toBe(new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(new Date("2026-11-09T14:20:00Z")));
});

test("sun below the horizon has no progress", () => {
  const sun = { state: "below_horizon", attributes: { next_rising: "2026-11-10T05:02:00+00:00", next_setting: "2026-11-10T14:19:00+00:00" } };
  expect(buildDetailsValues(hassWith({}, sun), "weather.home", undefined).sun.progress).toBe(-1);
});

test("eight hourly slots, padded and hidden when missing", () => {
  const v = buildDetailsValues(hassWith({}), "weather.home", [
    { datetime: "2026-11-09T10:00:00+00:00", condition: "rainy", temperature: 4.4 },
    { datetime: "2026-11-09T11:00:00+00:00", condition: "cloudy", temperature: 5 },
  ]);
  expect(v.hours).toHaveLength(8);
  expect(v.hours[0]).toMatchObject({ high: "4°", condition: "rainy", visible: true, low: "" });
  expect(v.hours[2].visible).toBe(false);
});
