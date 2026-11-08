import { LitElement, html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import type { RiveWeatherCardConfig } from "../cards/rive-weather-card";
import type { HomeAssistant } from "../types";

// Uses HA's built-in <ha-form>, available inside the card editor dialog.
const SCHEMA = [
  { name: "entity", required: true, selector: { entity: { domain: "weather" } } },
  { name: "name", selector: { text: {} } },
] as const;

const LABELS: Record<string, string> = {
  entity: "Weather entity",
  name: "Name (optional, replaces the location)",
};

export class RiveWeatherCardEditor extends LitElement {
  @property({ attribute: false }) hass?: HomeAssistant;
  @state() private config?: RiveWeatherCardConfig;

  setConfig(config: RiveWeatherCardConfig): void {
    this.config = config;
  }

  protected override render() {
    if (!this.hass || !this.config) return nothing;
    return html`
      <ha-form
        .hass=${this.hass}
        .data=${this.config}
        .schema=${SCHEMA}
        .computeLabel=${(s: { name: string }) => LABELS[s.name] ?? s.name}
        @value-changed=${this.onValueChanged}
      ></ha-form>
    `;
  }

  private onValueChanged(ev: CustomEvent<{ value: RiveWeatherCardConfig }>): void {
    ev.stopPropagation();
    const config = { ...ev.detail.value };
    if (!config.name) delete config.name;
    this.config = config;
    this.dispatchEvent(
      new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true }),
    );
  }
}

if (!customElements.get("rive-weather-card-editor")) {
  customElements.define("rive-weather-card-editor", RiveWeatherCardEditor);
}
