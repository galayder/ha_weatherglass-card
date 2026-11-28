import { LitElement, html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import type { RiveWeatherCardConfig } from "../cards/rive-weather-card";
import type { HomeAssistant } from "../types";

// Mirrors the options of HA's own Weather forecast card editor, using HA's
// built-in <ha-form> (available inside the card editor dialog).

type Show = "show_both" | "show_current" | "show_forecast";
type FormData = Omit<RiveWeatherCardConfig, "show_current" | "show_forecast"> & { show: Show };

const SCHEMA = [
  { name: "entity", required: true, selector: { entity: { domain: "weather" } } },
  { name: "name", selector: { text: {} } },
  {
    type: "grid",
    name: "",
    schema: [
      { name: "secondary_info_attribute", selector: { attribute: {} }, context: { filter_entity: "entity" } },
      { name: "round_temperature", selector: { boolean: {} } },
    ],
  },
  { name: "show_details", selector: { boolean: {} } },
  {
    name: "forecast_type",
    selector: {
      select: {
        mode: "list",
        options: [
          { value: "daily", label: "Daily" },
          { value: "hourly", label: "Hourly" },
          { value: "twice_daily", label: "Twice daily" },
        ],
      },
    },
  },
  {
    name: "show",
    selector: {
      select: {
        mode: "list",
        options: [
          { value: "show_both", label: "Show current weather and forecast" },
          { value: "show_current", label: "Show only current weather" },
          { value: "show_forecast", label: "Show only forecast" },
        ],
      },
    },
  },
  {
    name: "tap_action",
    selector: {
      select: {
        mode: "dropdown",
        options: [
          { value: "details", label: "Rive weather details" },
          { value: "more-info", label: "Home Assistant more info" },
          { value: "none", label: "Nothing" },
        ],
      },
    },
  },
] as const;

const LABELS: Record<string, string> = {
  entity: "Entity",
  name: "Name (optional, replaces the location)",
  secondary_info_attribute: "Secondary info attribute (replaces high / low)",
  round_temperature: "Round temperature",
  show_details: "Show details row (wind, humidity, pressure, UV)",
  forecast_type: "Forecast type",
  show: "Weather to show",
  tap_action: "Tap action",
};

export class RiveWeatherCardEditor extends LitElement {
  @property({ attribute: false }) hass?: HomeAssistant;
  @state() private config?: RiveWeatherCardConfig;

  setConfig(config: RiveWeatherCardConfig): void {
    this.config = config;
  }

  private get formData(): FormData {
    const { show_current, show_forecast, ...rest } = this.config!;
    const show: Show =
      show_current === false ? "show_forecast" : show_forecast === false ? "show_current" : "show_both";
    return {
      round_temperature: true,
      show_details: true,
      forecast_type: "daily",
      tap_action: "details",
      ...rest,
      show,
    };
  }

  protected override render() {
    if (!this.hass || !this.config) return nothing;
    return html`
      <ha-form
        .hass=${this.hass}
        .data=${this.formData}
        .schema=${SCHEMA}
        .computeLabel=${(s: { name: string }) => LABELS[s.name] ?? s.name}
        @value-changed=${this.onValueChanged}
      ></ha-form>
    `;
  }

  private onValueChanged(ev: CustomEvent<{ value: FormData }>): void {
    ev.stopPropagation();
    const { show, ...rest } = ev.detail.value;
    const config = { ...rest } as RiveWeatherCardConfig;
    if (show === "show_current") config.show_forecast = false;
    if (show === "show_forecast") config.show_current = false;
    // Keep YAML tidy: drop options left at their defaults.
    if (!config.name) delete config.name;
    if (!config.secondary_info_attribute) delete config.secondary_info_attribute;
    if (config.round_temperature === true) delete config.round_temperature;
    if (config.show_details === true) delete config.show_details;
    if (config.forecast_type === "daily") delete config.forecast_type;
    if (config.tap_action === "details") delete config.tap_action;
    this.config = config;
    this.dispatchEvent(
      new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true }),
    );
  }
}

if (!customElements.get("weatherglass-card-editor")) {
  customElements.define("weatherglass-card-editor", RiveWeatherCardEditor);
}
