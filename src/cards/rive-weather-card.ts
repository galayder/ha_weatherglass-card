import type { Rive } from "@rive-app/webgl2";
import { BaseRiveCard } from "./base-rive-card";
import { assetUrl } from "../assets";
import { ensureFallbackFonts, loadFont, ROBOTO_URL } from "../fonts/font-loader";
import { ForecastSubscription } from "../weather/forecast";
import { buildWeatherValues, type ForecastItem, type WeatherValues } from "../weather/values";
import type { BaseRiveCardConfig, HomeAssistant, RiveFitName } from "../types";

export interface RiveWeatherCardConfig extends BaseRiveCardConfig {
  entity: string;
  /** Replaces the location text (the entity's friendly name). */
  name?: string;
}

export const RIVE_WEATHER_CARD_TAG = "rive-weather-card";

/** How long to hold the text fade-in while waiting for the first forecast. */
const FORECAST_WAIT_MS = 1500;

/**
 * HA's Weather forecast card layout (current + 5-day daily forecast) drawn in
 * Rive (rives/source/weather). The card computes localised strings, makes
 * sure fonts for them are loaded, writes them into the `Weather` view model,
 * then fires `reveal` once per Rive instance to play the text fade-in.
 */
export class RiveWeatherCard extends BaseRiveCard<RiveWeatherCardConfig> {
  private forecast?: ForecastItem[];
  private forecastReceived = false;
  private readonly forecastSubscription = new ForecastSubscription((items) => {
    this.forecast = items;
    this.forecastReceived = items !== undefined;
    this.requestSync();
  });
  private syncGeneration = 0;
  private revealedFor?: Rive;
  private revealTimer?: ReturnType<typeof setTimeout>;

  static async getConfigElement(): Promise<HTMLElement> {
    await import("../editors/rive-weather-card-editor");
    return document.createElement("rive-weather-card-editor");
  }

  static getStubConfig(hass: HomeAssistant): Partial<RiveWeatherCardConfig> {
    return { entity: Object.keys(hass.states).find((id) => id.startsWith("weather.")) ?? "" };
  }

  override getCardSize(): number {
    return 4;
  }

  override getGridOptions(): Record<string, number> {
    return { columns: 12, rows: 4, min_columns: 6, min_rows: 3 };
  }

  protected override defaultSrc(): string {
    return assetUrl("weather.riv");
  }

  protected override defaultStateMachine(): string {
    return "Weather SM";
  }

  protected override defaultFit(): RiveFitName {
    return "layout";
  }

  protected override defaultHeight(): string {
    return "230px";
  }

  protected validateConfig(config: RiveWeatherCardConfig): void {
    if (!config.entity || !config.entity.startsWith("weather.")) {
      throw new Error("You must set 'entity' to a weather entity, e.g. weather.home");
    }
  }

  protected watchedEntities(): string[] {
    return this.config ? [this.config.entity, "sun.sun"] : [];
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.forecastSubscription.update(this.hass, this.config?.entity);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.forecastSubscription.close();
    clearTimeout(this.revealTimer);
    this.revealedFor = undefined;
  }

  protected override updated(changed: Map<PropertyKey, unknown>): void {
    super.updated(changed);
    if (changed.has("config")) this.forecastSubscription.update(this.hass, this.config?.entity);
  }

  protected override shouldUpdate(changed: Map<PropertyKey, unknown>): boolean {
    // hass changes don't re-render, but the forecast subscription follows the connection.
    if (changed.has("hass")) this.forecastSubscription.update(this.hass, this.config?.entity);
    return super.shouldUpdate(changed);
  }

  protected syncToRive(hass: HomeAssistant, rive: Rive): void {
    void this.sync(hass, rive);
  }

  private async sync(hass: HomeAssistant, rive: Rive): Promise<void> {
    const config = this.config;
    if (!config) return;
    const generation = ++this.syncGeneration;
    const values = buildWeatherValues(hass, config.entity, this.forecast, config.name);

    // Fonts first, so text never appears in a fallback-less half state.
    await Promise.all([loadFont(ROBOTO_URL), ensureFallbackFonts(textsOf(values), hass.locale.language)]);
    if (generation !== this.syncGeneration || this.rive !== rive) return;

    this.writeValues(values);
    this.scheduleReveal(rive);
  }

  private writeValues(v: WeatherValues): void {
    this.setVmEnum("condition", v.condition);
    this.setVmBoolean("isNight", v.isNight);
    this.setVmString("conditionLabel", v.conditionLabel);
    this.setVmString("location", v.location);
    this.setVmString("temperature", v.temperature);
    this.setVmString("highLow", v.highLow);
    v.days.forEach((day, i) => {
      const p = `day${i + 1}`;
      this.setVmString(`${p}/name`, day.name);
      this.setVmString(`${p}/high`, day.high);
      this.setVmString(`${p}/low`, day.low);
      this.setVmEnum(`${p}/condition`, day.condition);
      this.setVmBoolean(`${p}/visible`, day.visible);
    });
  }

  /** Fire `reveal` once per Rive instance, after the forecast arrives or a short wait. */
  private scheduleReveal(rive: Rive): void {
    if (this.revealedFor === rive) return;
    const reveal = () => {
      clearTimeout(this.revealTimer);
      this.revealTimer = undefined;
      if (this.rive !== rive || this.revealedFor === rive) return;
      this.revealedFor = rive;
      this.fireVmTrigger("reveal");
    };
    if (this.forecastReceived || !this.supportsForecast()) reveal();
    else this.revealTimer ??= setTimeout(reveal, FORECAST_WAIT_MS);
  }

  private supportsForecast(): boolean {
    const features = this.hass?.states[this.config?.entity ?? ""]?.attributes.supported_features;
    return typeof features === "number" && (features & 1) === 1;
  }

  protected override handleTap(): void {
    if (!this.config) return;
    this.dispatchEvent(
      new CustomEvent("hass-more-info", {
        detail: { entityId: this.config.entity },
        bubbles: true,
        composed: true,
      }),
    );
  }
}

function textsOf(v: WeatherValues): string[] {
  return [v.conditionLabel, v.location, v.temperature, v.highLow, ...v.days.flatMap((d) => [d.name, d.high, d.low])];
}
