import { expect, test, vi } from "vitest";
import { ForecastSubscription } from "../src/weather/forecast";
import type { HassConnection, HomeAssistant } from "../src/types";
import type { ForecastItem } from "../src/weather/values";

type Event = { type: "daily"; forecast: ForecastItem[] | null };

/** A fake HA connection that records subscriptions and lets tests emit events. */
function fakeConnection(opts: { reject?: boolean; deferred?: boolean } = {}) {
  const subs: Array<{ msg: Record<string, unknown>; emit: (e: Event) => void; unsub: ReturnType<typeof vi.fn> }> = [];
  const pending: Array<() => void> = [];
  const connection: HassConnection = {
    subscribeMessage: <T>(cb: (m: T) => void, msg: Record<string, unknown>) => {
      if (opts.reject) return Promise.reject(new Error("not supported"));
      const unsub = vi.fn(async () => undefined);
      subs.push({ msg, emit: (e) => cb(e as T), unsub });
      if (!opts.deferred) return Promise.resolve(unsub);
      return new Promise((resolve) => pending.push(() => resolve(unsub)));
    },
  };
  return { connection, subs, resolveAll: () => pending.splice(0).forEach((r) => r()) };
}

function hassWith(connection: HassConnection, features = 3): HomeAssistant {
  const entity = (id: string) => ({
    entity_id: id,
    state: "cloudy",
    attributes: { supported_features: features },
    last_changed: "",
    last_updated: "",
  });
  return {
    states: { "weather.a": entity("weather.a"), "weather.b": entity("weather.b") },
    connection,
    locale: { language: "en" },
    config: { time_zone: "UTC" },
    language: "en",
    themes: { darkMode: false },
    callService: async () => undefined,
    formatEntityState: (e) => e.state,
    formatEntityAttributeValue: () => "",
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const day: ForecastItem = { datetime: "2026-11-08T11:00:00+00:00", temperature: 3.9, templow: 3.7 };

test("subscribes once per entity and forwards forecasts", async () => {
  const fc = fakeConnection();
  const hass = hassWith(fc.connection);
  const onForecast = vi.fn();
  const sub = new ForecastSubscription(onForecast);
  sub.update(hass, "weather.a");
  sub.update(hass, "weather.a");
  await flush();
  expect(fc.subs).toHaveLength(1);
  expect(fc.subs[0].msg).toEqual({ type: "weather/subscribe_forecast", entity_id: "weather.a", forecast_type: "daily" });
  fc.subs[0].emit({ type: "daily", forecast: [day] });
  expect(onForecast).toHaveBeenLastCalledWith([day]);
  fc.subs[0].emit({ type: "daily", forecast: null });
  expect(onForecast).toHaveBeenLastCalledWith(undefined);
});

// Review Focus 4
test("changing entity closes the old subscription first", async () => {
  const fc = fakeConnection();
  const hass = hassWith(fc.connection);
  const onForecast = vi.fn();
  const sub = new ForecastSubscription(onForecast);
  sub.update(hass, "weather.a");
  await flush();
  sub.update(hass, "weather.b");
  await flush();
  expect(fc.subs).toHaveLength(2);
  expect(fc.subs[0].unsub).toHaveBeenCalledTimes(1);
  expect(fc.subs[1].msg.entity_id).toBe("weather.b");
  expect(onForecast).toHaveBeenCalledWith(undefined);
  fc.subs[0].emit({ type: "daily", forecast: [day] });
  expect(onForecast).not.toHaveBeenCalledWith([day]);
});

test("a new hass.connection resubscribes", async () => {
  const first = fakeConnection();
  const second = fakeConnection();
  const sub = new ForecastSubscription(vi.fn());
  sub.update(hassWith(first.connection), "weather.a");
  await flush();
  sub.update(hassWith(second.connection), "weather.a");
  await flush();
  expect(first.subs[0].unsub).toHaveBeenCalledTimes(1);
  expect(second.subs).toHaveLength(1);
});

test("a subscription that resolves after being superseded is closed", async () => {
  const fc = fakeConnection({ deferred: true });
  const hass = hassWith(fc.connection);
  const sub = new ForecastSubscription(vi.fn());
  sub.update(hass, "weather.a");
  sub.update(hass, "weather.b");
  fc.resolveAll();
  await flush();
  expect(fc.subs[0].unsub).toHaveBeenCalledTimes(1);
  expect(fc.subs[1].unsub).not.toHaveBeenCalled();
});

test("close() unsubscribes and ignores late events", async () => {
  const fc = fakeConnection();
  const onForecast = vi.fn();
  const sub = new ForecastSubscription(onForecast);
  sub.update(hassWith(fc.connection), "weather.a");
  await flush();
  sub.close();
  await flush();
  expect(fc.subs[0].unsub).toHaveBeenCalledTimes(1);
  fc.subs[0].emit({ type: "daily", forecast: [day] });
  expect(onForecast).not.toHaveBeenCalledWith([day]);
});

// Review Focus 3
test("entity without daily support does not subscribe", async () => {
  const fc = fakeConnection();
  const onForecast = vi.fn();
  const sub = new ForecastSubscription(onForecast);
  sub.update(hassWith(fc.connection, 2), "weather.a");
  await flush();
  expect(fc.subs).toHaveLength(0);
  expect(onForecast).toHaveBeenCalledWith(undefined);
});

test("subscribe rejection is swallowed", async () => {
  const fc = fakeConnection({ reject: true });
  const onForecast = vi.fn();
  const sub = new ForecastSubscription(onForecast);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  sub.update(hassWith(fc.connection), "weather.a");
  await flush();
  expect(onForecast).toHaveBeenCalledWith(undefined);
  warn.mockRestore();
});

// forecast_type option of HA's Weather forecast card.
test("subscribes to the requested forecast type", async () => {
  const fc = fakeConnection();
  const sub = new ForecastSubscription(vi.fn());
  sub.update(hassWith(fc.connection, 3), "weather.a", "hourly");
  await flush();
  expect(fc.subs[0].msg).toEqual({ type: "weather/subscribe_forecast", entity_id: "weather.a", forecast_type: "hourly" });
});

test("changing the forecast type resubscribes", async () => {
  const fc = fakeConnection();
  const sub = new ForecastSubscription(vi.fn());
  const hass = hassWith(fc.connection, 7);
  sub.update(hass, "weather.a", "daily");
  await flush();
  sub.update(hass, "weather.a", "twice_daily");
  await flush();
  expect(fc.subs[0].unsub).toHaveBeenCalledTimes(1);
  expect(fc.subs[1].msg.forecast_type).toBe("twice_daily");
});

test("an unsupported forecast type does not subscribe", async () => {
  const fc = fakeConnection();
  const onForecast = vi.fn();
  const sub = new ForecastSubscription(onForecast);
  sub.update(hassWith(fc.connection, 1), "weather.a", "hourly"); // daily only
  await flush();
  expect(fc.subs).toHaveLength(0);
  expect(onForecast).toHaveBeenCalledWith(undefined);
});

test("repeated updates for an unsupported type notify only once", async () => {
  const fc = fakeConnection();
  const onForecast = vi.fn();
  const sub = new ForecastSubscription(onForecast);
  const hass = hassWith(fc.connection, 1);
  sub.update(hass, "weather.a", "hourly");
  sub.update(hass, "weather.a", "hourly");
  sub.update(hass, "weather.a", "hourly");
  await flush();
  expect(onForecast).toHaveBeenCalledTimes(1);
});
