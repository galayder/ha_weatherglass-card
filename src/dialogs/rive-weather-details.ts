import { css, html, nothing, type TemplateResult } from "lit";
import type { Rive } from "@rive-app/webgl2";
import { BaseRiveCard } from "../cards/base-rive-card";
import type { RiveWeatherCardConfig } from "../cards/rive-weather-card";
import { assetUrl } from "../assets";
import { ensureFallbackFonts, loadFont, ROBOTO_URL } from "../fonts/font-loader";
import { ForecastSubscription, supports } from "../weather/forecast";
import { buildDetailsValues, type DetailsValues } from "../weather/details";
import type { ForecastItem } from "../weather/values";
import type { HomeAssistant, RiveFitName } from "../types";

export const RIVE_WEATHER_DETAILS_TAG = "rive-weather-details";

/** Artboard height in points; the width follows the dialog (Fit.Layout). */
const PANEL_HEIGHT = 470;
const CLOSE_MS = 180;

/** What the dialog needs from the card that opened it. */
interface DetailsHost extends HTMLElement {
  openMoreInfo(): void;
}

/**
 * The card's own details dialog: the "Details" artboard of weather.riv in a
 * modal over the dashboard, with the same live sky as the card, an hourly
 * forecast and tiles for wind, humidity, pressure, sun and UV. Closes with
 * the ✕ button, Esc or a click on the backdrop; "More info" hands over to
 * Home Assistant's standard dialog.
 */
export class RiveWeatherDetails extends BaseRiveCard<RiveWeatherCardConfig> {
  host?: DetailsHost;
  private hourly?: ForecastItem[];
  private closing = false;
  private syncGeneration = 0;
  private readonly hourlySubscription = new ForecastSubscription((items) => {
    this.hourly = items;
    this.requestSync();
  });
  private readonly onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") this.close();
  };

  protected override defaultSrc(): string {
    return assetUrl("weather.riv");
  }

  protected override defaultStateMachine(): string {
    return "Details SM";
  }

  protected override usesGpuCanvas(): boolean {
    return true;
  }

  protected override defaultFit(): RiveFitName {
    return "layout";
  }

  protected override defaultHeight(): string {
    return `${PANEL_HEIGHT}px`;
  }

  protected validateConfig(): void {}

  protected watchedEntities(): string[] {
    return this.config ? [this.config.entity, "sun.sun"] : [];
  }

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("keydown", this.onKeyDown);
    this.updateHourly();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("keydown", this.onKeyDown);
    this.hourlySubscription.close();
  }

  protected override shouldUpdate(changed: Map<PropertyKey, unknown>): boolean {
    if (changed.has("hass")) this.updateHourly();
    return super.shouldUpdate(changed);
  }

  private updateHourly(): void {
    if (!this.isConnected || !this.hass || !this.config) return;
    // Hourly when the provider has it, otherwise its daily forecast.
    const type = supports(this.hass, this.config.entity, "hourly") ? "hourly" : "daily";
    this.hourlySubscription.update(this.hass, this.config.entity, type);
  }

  protected syncToRive(hass: HomeAssistant, rive: Rive): void {
    this.sync(hass, rive).catch((err: unknown) => console.warn("ha-rive-cards: details sync failed", err));
  }

  private async sync(hass: HomeAssistant, rive: Rive): Promise<void> {
    const config = this.config;
    if (!config) return;
    const generation = ++this.syncGeneration;
    const v = buildDetailsValues(hass, config.entity, this.hourly, {
      name: config.name,
      roundTemperature: config.round_temperature,
    });
    await Promise.all([loadFont(ROBOTO_URL), ensureFallbackFonts(textsOf(v), hass.locale.language)]);
    if (generation !== this.syncGeneration || this.rive !== rive) return;
    this.writeValues(v);
  }

  private writeValues(v: DetailsValues): void {
    this.setVmEnum("condition", v.condition);
    this.setVmEnum("timeOfDay", v.timeOfDay);
    this.setVmBoolean("isNight", v.isNight);
    this.setVmString("conditionLabel", v.conditionLabel);
    this.setVmString("location", v.location);
    this.setVmString("temperature", v.temperature);
    this.setVmNumber("windSpeed", v.windSpeed);
    this.setVmNumber("moonPhase", v.moonPhase);
    this.setVmNumber("sunElevation", v.sunElevation);
    this.setVmNumber("fogAmount", v.fogAmount);
    this.setVmNumber("cloudCover", v.cloudCover);
    this.setVmNumber("highCloud", v.highCloud);
    this.setVmNumber("clearing", v.clearing);
    this.setVmNumber("sunPath", v.sunPath);
    this.setVmNumber("moonPath", v.moonPath);
    v.hours.forEach((hour, i) => {
      const p = `hour${i + 1}`;
      this.setVmString(`${p}/name`, hour.name);
      this.setVmString(`${p}/high`, hour.high);
      this.setVmString(`${p}/low`, hour.low);
      this.setVmEnum(`${p}/condition`, hour.condition);
      this.setVmBoolean(`${p}/visible`, hour.visible);
      this.setVmBoolean(`${p}/night`, hour.night);
    });
    this.setVmString("windLabel", v.wind.label);
    this.setVmString("windValue", v.wind.value);
    this.setVmString("windDirection", v.wind.direction);
    this.setVmNumber("windBearing", v.wind.bearing);
    this.setVmString("humidityLabel", v.humidity.label);
    this.setVmString("humidityValue", v.humidity.value);
    this.setVmNumber("humidity", v.humidity.level);
    this.setVmString("pressureLabel", v.pressure.label);
    this.setVmString("pressureValue", v.pressure.value);
    this.setVmString("uvLabel", v.uv.label);
    this.setVmString("uvValue", v.uv.value);
    this.setVmString("sunriseLabel", v.sun.sunriseLabel);
    this.setVmString("sunrise", v.sun.sunrise);
    this.setVmString("sunsetLabel", v.sun.sunsetLabel);
    this.setVmString("sunset", v.sun.sunset);
    this.setVmNumber("sunProgress", v.sun.progress);
  }

  close(): void {
    if (this.closing) return;
    this.closing = true;
    this.classList.add("closing");
    setTimeout(() => this.remove(), CLOSE_MS);
  }

  private moreInfo(): void {
    const host = this.host;
    this.close();
    host?.openMoreInfo();
  }

  protected override render(): TemplateResult {
    if (!this.config) return html``;
    return html`
      <div class="backdrop" @click=${() => this.close()}></div>
      <div class="panel" role="dialog" aria-modal="true" aria-label=${this.config.name ?? "Weather"}>
        ${super.render()}
        <div class="actions">
          <button class="more" @click=${() => this.moreInfo()}>More info</button>
          <button class="close" aria-label="Close" @click=${() => this.close()}>✕</button>
        </div>
        ${this.loadError ? html`<div class="error">${this.loadError}</div>` : nothing}
      </div>
    `;
  }

  static override styles = [
    BaseRiveCard.styles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 1000;
        display: flex;
        align-items: center;
        justify-content: center;
        animation: fade-in 180ms ease-out;
      }
      :host(.closing) {
        animation: fade-out ${CLOSE_MS}ms ease-in forwards;
      }
      .backdrop {
        position: absolute;
        inset: 0;
        background: rgba(0, 0, 0, 0.55);
      }
      .panel {
        position: relative;
        width: min(520px, calc(100vw - 24px));
        border-radius: 16px;
        overflow: hidden;
        box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
        animation: rise-in 220ms cubic-bezier(0.2, 0.9, 0.3, 1.1);
      }
      ha-card {
        border-radius: 16px;
        background: none;
        box-shadow: none;
      }
      canvas {
        cursor: default;
      }
      .actions {
        position: absolute;
        top: 10px;
        right: 10px;
        display: flex;
        gap: 6px;
      }
      button {
        font: 500 13px/1 Roboto, Noto, sans-serif;
        color: #fff;
        background: rgba(0, 0, 0, 0.25);
        border: 0;
        border-radius: 999px;
        padding: 7px 12px;
        cursor: pointer;
        backdrop-filter: blur(6px);
      }
      button:hover {
        background: rgba(0, 0, 0, 0.4);
      }
      button.close {
        padding: 7px 10px;
      }
      @media (max-width: 600px) {
        :host {
          align-items: flex-end;
        }
        .panel {
          width: 100vw;
          border-radius: 16px 16px 0 0;
        }
        ha-card {
          border-radius: 16px 16px 0 0;
        }
      }
      @keyframes fade-in {
        from {
          opacity: 0;
        }
      }
      @keyframes fade-out {
        to {
          opacity: 0;
        }
      }
      @keyframes rise-in {
        from {
          transform: translateY(16px) scale(0.98);
        }
      }
    `,
  ];
}

if (!customElements.get(RIVE_WEATHER_DETAILS_TAG)) {
  customElements.define(RIVE_WEATHER_DETAILS_TAG, RiveWeatherDetails);
}

/** Opens the details dialog for a card; returns it so the card can keep feeding it `hass`. */
export function openWeatherDetails(
  host: DetailsHost,
  hass: HomeAssistant,
  config: RiveWeatherCardConfig,
): RiveWeatherDetails {
  const dialog = document.createElement(RIVE_WEATHER_DETAILS_TAG) as RiveWeatherDetails;
  dialog.host = host;
  dialog.hass = hass;
  dialog.setConfig({ ...config, artboard: "Details", state_machine: undefined, height: undefined });
  document.body.appendChild(dialog);
  return dialog;
}

function textsOf(v: DetailsValues): string[] {
  return [
    v.conditionLabel, v.location, v.temperature,
    v.wind.label, v.wind.value, v.humidity.label, v.humidity.value,
    v.pressure.label, v.pressure.value, v.uv.label, v.uv.value,
    v.sun.sunriseLabel, v.sun.sunrise, v.sun.sunsetLabel, v.sun.sunset,
    ...v.hours.flatMap((h) => [h.name, h.high]),
  ];
}
