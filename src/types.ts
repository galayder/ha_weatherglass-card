// Minimal Home Assistant frontend types used by the cards.

export interface HassEntity {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed: string;
  last_updated: string;
}

export interface HassConnection {
  subscribeMessage<T>(
    callback: (message: T) => void,
    message: Record<string, unknown>,
  ): Promise<() => Promise<void>>;
}

export interface HomeAssistant {
  states: Record<string, HassEntity>;
  callService(
    domain: string,
    service: string,
    serviceData?: Record<string, unknown>,
  ): Promise<unknown>;
  connection: HassConnection;
  language: string;
  locale: { language: string };
  config: { time_zone: string; latitude?: number; longitude?: number };
  themes: { darkMode: boolean } & Record<string, unknown>;
  formatEntityState(entity: HassEntity, state?: string): string;
  formatEntityAttributeValue(entity: HassEntity, attribute: string, value?: unknown): string;
  /** Localised attribute name, e.g. "Humidity" (HA 2023.9+). */
  formatEntityAttributeName?(entity: HassEntity, attribute: string): string;
  localize?(key: string): string;
}

export interface LovelaceCardConfig {
  type: string;
  [key: string]: unknown;
}

export type RiveFitName =
  | "cover"
  | "contain"
  | "fill"
  | "fitWidth"
  | "fitHeight"
  | "none"
  | "scaleDown"
  | "layout";

export interface BaseRiveCardConfig extends LovelaceCardConfig {
  /** URL of the .riv file, e.g. /local/rives/light.riv. Optional for cards that ship their own. */
  src?: string;
  artboard?: string;
  state_machine?: string;
  fit?: RiveFitName;
  /** Canvas height in CSS units, e.g. "200px". */
  height?: string;
}

export interface CustomCardEntry {
  type: string;
  name: string;
  description: string;
  preview?: boolean;
  documentationURL?: string;
}

declare global {
  interface Window {
    customCards?: CustomCardEntry[];
  }
}
