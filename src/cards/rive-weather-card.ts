import type { Rive } from "@rive-app/webgl2";
import { BaseRiveCard } from "./base-rive-card";
import { RevealScheduler } from "./reveal-scheduler";
import { assetUrl } from "../assets";
import { ensureFallbackFonts, loadFont, ROBOTO_URL } from "../fonts/font-loader";
import { ForecastSubscription, supports } from "../weather/forecast";
import { buildWeatherValues, type ForecastItem, type ForecastType, type WeatherValues } from "../weather/values";
import { buildDetailsValues, type DetailsValues } from "../weather/details";
import { inkColors, LevelFade, mixInk, type Ink } from "../weather/ink";
import { pillLightDirections } from "../weather/pill-light";
import { mixRim, rimStyle, type RimStyle } from "../weather/rim-light";
import type { BaseRiveCardConfig, HomeAssistant, RiveFitName } from "../types";
import type { RiveWeatherDetails } from "../dialogs/rive-weather-details";

export type WeatherTapAction = "details" | "more-info" | "none";

/** Same options as HA's Weather forecast card, plus `tap_action`. */
export interface RiveWeatherCardConfig extends BaseRiveCardConfig {
  entity: string;
  /** Replaces the location text (the entity's friendly name). */
  name?: string;
  show_current?: boolean;
  show_forecast?: boolean;
  /** Third row: wind speed and direction, humidity, pressure, UV index. */
  show_details?: boolean;
  forecast_type?: ForecastType;
  /** Attribute shown instead of today's high / low, e.g. "humidity". */
  secondary_info_attribute?: string;
  /** Whole degrees (default) or one decimal. */
  round_temperature?: boolean;
  /** "details": the Rive details dialog (default); "more-info": HA's dialog. */
  tap_action?: WeatherTapAction;
}

export const RIVE_WEATHER_CARD_TAG = "weatherglass-card";
/** The card's type before it was named Weatherglass; still registered, so dashboards that use it keep working. */
export const LEGACY_WEATHER_CARD_TAG = "rive-weather-card";

const FORECAST_TYPES: ForecastType[] = ["daily", "hourly", "twice_daily"];
const TAP_ACTIONS: WeatherTapAction[] = ["details", "more-info", "none"];

/** How long to hold the text fade-in while waiting for the first forecast. */
const FORECAST_WAIT_MS = 1500;

/** Canvas heights (px) for each combination of shown sections. */
// Canvas heights per layout; the details row adds a little less under the
// forecast (it sits close to it) than under the current weather alone.
const HEIGHT = { both: 230, current: 104, forecast: 140 };
const DETAILS_HEIGHT = { both: 32, current: 44, forecast: 40 };

/**
 * HA's Weather forecast card layout (current + forecast) drawn in Rive
 * (rives/source/weather). The card computes localised strings, makes sure
 * fonts for them are loaded, writes them into the `Weather` view model, then
 * fires `reveal` once per Rive instance to play the text fade-in.
 */
/** Conditions clear enough for the sun / moon to cast a highlight. */
const CLEAR_SKIES = new Set<string>(["sunny", "clearNight", "partlyCloudy", "windy", "windyVariant"]);

export class RiveWeatherCard extends BaseRiveCard<RiveWeatherCardConfig> {
  /** What the third-row pills last showed (undefined before the first write). */
  private pillsShown?: string;
  private forecast?: ForecastItem[];
  private forecastReceived = false;
  private readonly forecastSubscription = new ForecastSubscription((items) => {
    this.forecast = items;
    this.forecastReceived = items !== undefined;
    this.requestSync();
  });
  /** The hourly forecast too (when the card shows another type): tells whether the sky is clearing. */
  private hourly?: ForecastItem[];
  private readonly hourlySubscription = new ForecastSubscription((items) => {
    this.hourly = items;
    this.requestSync();
  });
  private syncGeneration = 0;
  /** Pill rim highlight colour / blur eases between styles as the light changes. */
  private rimShown?: RimStyle;
  private rimFrom?: RimStyle;
  private rimTo?: RimStyle;
  private readonly rimFade = new LevelFade((t) => {
    if (!this.rimFrom || !this.rimTo) return;
    this.rimShown = mixRim(this.rimFrom, this.rimTo, t);
    this.setVmColor("pillRimColor", this.rimShown.color);
    this.setVmColor("pillRimShade", this.rimShown.shade);
    this.setVmNumber("pillRimBlur", this.rimShown.blur);
  });
  /** Text colour eases between white and dark as the sky behind it changes. */
  private inkShown?: Ink;
  private inkFrom?: Ink;
  private inkTo?: Ink;
  private readonly inkFade = new LevelFade((t) => {
    if (!this.inkFrom || !this.inkTo) return;
    this.inkShown = mixInk(this.inkFrom, this.inkTo, t);
    this.writeInk(this.inkShown);
  });
  /** The open details dialog, kept supplied with fresh `hass`. */
  private detailsDialog?: RiveWeatherDetails;
  /** Fires `reveal` once per Rive instance: when the forecast is in, or after a short wait. */
  private readonly reveal = new RevealScheduler<Rive>((rive) => {
    if (this.rive === rive) this.fireVmTrigger("reveal");
  }, FORECAST_WAIT_MS);

  static async getConfigElement(): Promise<HTMLElement> {
    await import("../editors/rive-weather-card-editor");
    return document.createElement("weatherglass-card-editor");
  }

  static getStubConfig(hass: HomeAssistant): Partial<RiveWeatherCardConfig> {
    return { entity: Object.keys(hass.states).find((id) => id.startsWith("weather.")) ?? "" };
  }

  override getCardSize(): number {
    return Math.max(1, Math.round(this.canvasHeight() / 56));
  }

  override getGridOptions(): Record<string, number> {
    const rows = Math.max(2, Math.ceil(this.canvasHeight() / 56));
    return { columns: 12, rows, min_columns: 6, min_rows: rows };
  }

  protected override defaultSrc(): string {
    return assetUrl("weather.riv");
  }

  /** weather.riv also holds the details dialog and a dev-only Playground. */
  protected override defaultArtboard(): string {
    return "Weather";
  }

  protected override defaultStateMachine(): string {
    return "Weather SM";
  }

  /** The background clouds are a WGSL shader (rives/source/weather/clouds.wgsl). */
  protected override usesGpuCanvas(): boolean {
    return true;
  }

  protected override defaultFit(): RiveFitName {
    return "layout";
  }

  protected override defaultHeight(): string {
    return `${this.canvasHeight()}px`;
  }

  private canvasHeight(): number {
    const current = this.config?.show_current !== false;
    const forecast = this.config?.show_forecast !== false;
    const layout = current && !forecast ? "current" : !current && forecast ? "forecast" : "both";
    const details = this.config?.show_details !== false ? DETAILS_HEIGHT[layout] : 0;
    return HEIGHT[layout] + details;
  }

  private forecastType(): ForecastType {
    return this.config?.forecast_type ?? "daily";
  }

  protected validateConfig(config: RiveWeatherCardConfig): void {
    if (!config.entity || !config.entity.startsWith("weather.")) {
      throw new Error("You must set 'entity' to a weather entity, e.g. weather.home");
    }
    if (config.forecast_type && !FORECAST_TYPES.includes(config.forecast_type)) {
      throw new Error(`'forecast_type' must be one of: ${FORECAST_TYPES.join(", ")}`);
    }
    if (config.tap_action && !TAP_ACTIONS.includes(config.tap_action)) {
      throw new Error(`'tap_action' must be one of: ${TAP_ACTIONS.join(", ")}`);
    }
    if (config.show_current === false && config.show_forecast === false) {
      throw new Error("'show_current' and 'show_forecast' can't both be false");
    }
  }

  protected watchedEntities(): string[] {
    return this.config ? [this.config.entity, "sun.sun"] : [];
  }

  /** Keep the forecast subscription in step with entity, type and connection; never while detached. */
  private updateForecastSubscription(): void {
    if (!this.isConnected) return;
    // Also needed with the forecast row hidden: today's high / low comes from it.
    this.forecastSubscription.update(this.hass, this.config?.entity, this.forecastType());
    // No second subscription when the card already shows the hourly forecast.
    this.hourlySubscription.update(this.hass, this.forecastType() === "hourly" ? undefined : this.config?.entity, "hourly");
  }

  /** Refreshes the time and date line on each new minute. */
  private clockTimer?: number;
  private scheduleClock(): void {
    window.clearTimeout(this.clockTimer);
    const msToMinute = 60_000 - (Date.now() % 60_000) + 50;
    this.clockTimer = window.setTimeout(() => {
      this.requestSync();
      this.scheduleClock();
    }, msToMinute);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.updateForecastSubscription();
    this.scheduleClock();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.inkFade.stop();
    this.rimFade.stop();
    window.clearTimeout(this.clockTimer);
    this.forecastSubscription.close();
    this.hourlySubscription.close();
    this.reveal.reset();
    this.pillsShown = undefined;
  }

  protected override updated(changed: Map<PropertyKey, unknown>): void {
    super.updated(changed);
    if (changed.has("config")) this.updateForecastSubscription();
  }

  protected override shouldUpdate(changed: Map<PropertyKey, unknown>): boolean {
    // hass changes don't re-render, but the forecast subscription follows the connection.
    if (changed.has("hass")) {
      this.updateForecastSubscription();
      if (this.detailsDialog?.isConnected) this.detailsDialog.hass = this.hass;
      else this.detailsDialog = undefined;
    }
    return super.shouldUpdate(changed);
  }

  protected syncToRive(hass: HomeAssistant, rive: Rive): void {
    this.sync(hass, rive).catch((err: unknown) => console.warn("weatherglass: weather sync failed", err));
  }

  private async sync(hass: HomeAssistant, rive: Rive): Promise<void> {
    const config = this.config;
    if (!config) return;
    const generation = ++this.syncGeneration;
    const values = buildWeatherValues(hass, config.entity, this.forecast, {
      name: config.name,
      forecastType: this.forecastType(),
      roundTemperature: config.round_temperature,
      secondaryAttribute: config.secondary_info_attribute,
      hourly: this.forecastType() === "hourly" ? this.forecast : this.hourly,
    });

    const tiles = buildDetailsValues(hass, config.entity, undefined, { name: config.name });

    // Fonts first, so text never appears in a fallback-less half state.
    await Promise.all([
      loadFont(ROBOTO_URL),
      ensureFallbackFonts([...textsOf(values), tiles.wind.value, tiles.humidity.value, tiles.pressure.value, tiles.uv.value], hass.locale.language),
    ]);
    if (generation !== this.syncGeneration || this.rive !== rive) return;

    this.writeValues(values);
    this.writeDetailsRow(tiles);
    this.setVmBoolean("showDetails", config.show_details !== false);
    this.setVmBoolean("showCurrent", config.show_current !== false);
    this.setVmBoolean("showForecast", config.show_forecast !== false);
    const waitForForecast = config.show_forecast !== false && this.supportsForecast();
    this.reveal.request(rive, this.forecastReceived || !waitForForecast);
  }

  private writeValues(v: WeatherValues): void {
    this.setVmEnum("condition", v.condition);
    this.setVmEnum("timeOfDay", v.timeOfDay);
    this.setVmBoolean("isNight", v.isNight);
    this.setVmString("conditionLabel", v.conditionLabel);
    this.setVmString("location", v.location);
    this.setVmString("dateTime", v.dateTime);
    this.setVmString("temperature", v.temperature);
    this.setVmString("highLow", v.highLow);
    this.setVmNumber("windSpeed", v.windSpeed);
    this.setVmNumber("moonPhase", v.moonPhase);
    this.setVmNumber("sunElevation", v.sunElevation);
    this.setVmNumber("sunPath", v.sunPath);
    this.setVmNumber("moonPath", v.moonPath);
    this.setVmNumber("fogAmount", v.fogAmount);
    // Round the card's own corners as the dashboard's theme rounds its cards.
    this.setVmNumber("cornerRadius", this.cardRadius());
    this.setVmNumber("cloudCover", v.cloudCover);
    this.setVmNumber("highCloud", v.highCloud);
    this.setVmNumber("clearing", v.clearing);
    this.easeInk({ darkness: v.textDarkness, tint: v.textTint });
    this.writePillLight(v);
    v.days.forEach((day, i) => {
      const p = `day${i + 1}`;
      this.setVmString(`${p}/name`, day.name);
      this.setVmString(`${p}/high`, day.high);
      this.setVmString(`${p}/low`, day.low);
      this.setVmEnum(`${p}/condition`, day.condition);
      this.setVmBoolean(`${p}/visible`, day.visible);
      this.setVmBoolean(`${p}/night`, day.night);
      this.setVmNumber(`${p}/graph`, day.graph);
    });
  }

  private writeInk(ink: Ink): void {
    const c = inkColors(ink);
    this.setVmColor("textColor", c.text);
    this.setVmColor("textMuted", c.muted);
    this.setVmColor("textHalo", c.halo);
  }

  /** Text colour eases (0.8 s) to the background's new ink; repeats leave a running ease alone. */
  private easeInk(target: Ink): void {
    const to = this.inkTo;
    if (to && to.darkness === target.darkness && to.tint === target.tint) {
      if (this.inkShown && this.inkShown.darkness === to.darkness && this.inkShown.tint === to.tint) this.writeInk(this.inkShown);
      return;
    }
    if (!this.inkShown) {
      this.inkShown = this.inkFrom = this.inkTo = target;
      this.writeInk(target);
      return;
    }
    this.inkFrom = this.inkShown;
    this.inkTo = target;
    this.inkFade.set(0);
    this.inkFade.to(1);
  }

  /**
   * Each third-row pill's rim highlight faces the sun (by day) or the moon
   * (by night) when the sky is clear enough to cast it; otherwise top-lit.
   */
  private writePillLight(v: WeatherValues): void {
    const width = this.canvas?.clientWidth || 400;
    const night = v.sunElevation <= -3;
    const lit = CLEAR_SKIES.has(v.condition);
    pillLightDirections(width, this.canvasHeight(), night ? v.moonPath : v.sunPath, lit).forEach((d, i) => {
      this.setVmNumber(`pill${i + 1}LightX`, d.x);
      this.setVmNumber(`pill${i + 1}LightY`, d.y);
    });
    // Colour and softness from the light: white sun, golden-hour orange /
    // peach, faint blurred moonlight that follows the phase.
    const illum = 0.5 - 0.5 * Math.cos(v.moonPhase * 2 * Math.PI);
    const target = rimStyle(v.sunElevation, v.timeOfDay === "morning", illum);
    const same = !!this.rimTo && this.rimTo.color === target.color && this.rimTo.shade === target.shade && this.rimTo.blur === target.blur;
    if (!this.rimShown) this.rimShown = this.rimFrom = this.rimTo = target;
    if (!this.rimShown || same || this.rimShown === target) {
      // Nothing new: leave a running blend alone; otherwise (re)write what's
      // shown, in case the Rive file was reloaded with its defaults.
      const settled = this.rimShown.color === this.rimTo!.color && this.rimShown.shade === this.rimTo!.shade
        && this.rimShown.blur === this.rimTo!.blur;
      if (settled) {
        this.setVmColor("pillRimColor", this.rimShown.color);
        this.setVmColor("pillRimShade", this.rimShown.shade);
        this.setVmNumber("pillRimBlur", this.rimShown.blur);
      }
      return;
    }
    this.rimFrom = this.rimShown;
    this.rimTo = target;
    this.rimFade.set(0);
    this.rimFade.to(1);
  }

  /** Third row: wind (speed + arrow from its bearing), humidity, pressure, UV. */
  private writeDetailsRow(t: DetailsValues): void {
    // When what the pills show changes, they play their entrance again.
    const shown = [t.wind.value, t.wind.bearing, t.humidity.value, t.pressure.value, t.uv.value].join("|");
    if (this.pillsShown !== undefined && this.pillsShown !== shown) this.fireVmTrigger("pillsRefresh");
    this.pillsShown = shown;
    this.setVmString("windValue", t.wind.value);
    this.setVmNumber("windBearing", t.wind.bearing);
    this.setVmString("humidityValue", t.humidity.value);
    this.setVmNumber("humidity", t.humidity.level);
    this.setVmString("pressureValue", t.pressure.value);
    this.setVmString("uvValue", t.uv.value);
  }

  private supportsForecast(): boolean {
    return !!this.hass && !!this.config && supports(this.hass, this.config.entity, this.forecastType());
  }

  protected override handleTap(): void {
    if (!this.config) return;
    const action = this.config.tap_action ?? "details";
    if (action === "none") return;
    if (action === "details") {
      void this.openDetails();
      return;
    }
    this.openMoreInfo();
  }

  /** HA's standard more-info dialog for the weather entity. */
  openMoreInfo(): void {
    if (!this.config) return;
    this.dispatchEvent(
      new CustomEvent("hass-more-info", {
        detail: { entityId: this.config.entity },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private async openDetails(): Promise<void> {
    if (!this.config || !this.hass) return;
    if (this.detailsDialog?.isConnected) return;
    const { openWeatherDetails } = await import("../dialogs/rive-weather-details");
    this.detailsDialog = openWeatherDetails(this, this.hass, this.config);
  }
}

function textsOf(v: WeatherValues): string[] {
  return [v.conditionLabel, v.location, v.temperature, v.highLow, ...v.days.flatMap((d) => [d.name, d.high, d.low])];
}
