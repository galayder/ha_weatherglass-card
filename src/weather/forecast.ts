import type { HassConnection, HomeAssistant } from "../types";
import type { ForecastItem } from "./values";

const DAILY_FORECAST_FEATURE = 1;

interface ForecastEvent {
  type: string;
  forecast: ForecastItem[] | null;
}

/**
 * Keeps exactly one `weather/subscribe_forecast` (daily) subscription open for
 * the current entity and HA connection. Forecasts are not entity attributes
 * in current HA, so cards must subscribe over the websocket.
 */
export class ForecastSubscription {
  private connection?: HassConnection;
  private entityId?: string;
  private unsubscribe?: Promise<(() => Promise<void>) | undefined>;
  /** Bumped on every swap; events and late subscriptions from older generations are dropped. */
  private generation = 0;
  /** False until the first update() after construction or close(). */
  private started = false;

  constructor(private readonly onForecast: (items: ForecastItem[] | undefined) => void) {}

  update(hass: HomeAssistant | undefined, entityId: string | undefined): void {
    const supported = !!hass && !!entityId && supportsDaily(hass, entityId);
    const connection = supported ? hass!.connection : undefined;
    const target = supported ? entityId : undefined;
    if (
      this.started &&
      connection === this.connection &&
      target === this.entityId &&
      (this.unsubscribe || !supported)
    ) {
      return;
    }

    this.close();
    this.started = true;
    this.onForecast(undefined);
    if (!supported) return;

    this.connection = connection;
    this.entityId = target;
    const generation = this.generation;
    this.unsubscribe = connection!
      .subscribeMessage<ForecastEvent>(
        (event) => {
          if (generation === this.generation) this.onForecast(event.forecast ?? undefined);
        },
        { type: "weather/subscribe_forecast", entity_id: target, forecast_type: "daily" },
      )
      .then((unsub) => {
        if (generation !== this.generation) {
          void unsub().catch(() => undefined);
          return undefined;
        }
        return unsub;
      })
      .catch((err: unknown) => {
        console.warn(`ha-rive-cards: forecast subscription for ${target} failed`, err);
        return undefined;
      });
  }

  close(): void {
    this.generation++;
    this.started = false;
    const pending = this.unsubscribe;
    this.unsubscribe = undefined;
    this.connection = undefined;
    this.entityId = undefined;
    void pending?.then((unsub) => unsub?.()).catch(() => undefined);
  }
}

function supportsDaily(hass: HomeAssistant, entityId: string): boolean {
  const features = hass.states[entityId]?.attributes.supported_features;
  return typeof features === "number" && (features & DAILY_FORECAST_FEATURE) === DAILY_FORECAST_FEATURE;
}
