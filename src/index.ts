import { LEGACY_WEATHER_CARD_TAG, RIVE_WEATHER_CARD_TAG, RiveWeatherCard } from "./cards/rive-weather-card";
import type { CustomCardEntry } from "./types";

const VERSION = "1.0.0";

// The published bundle is Weatherglass alone. (The generic rive-entity-card
// in src/cards is not registered: it is not part of this listing.)
const cards: Array<{ tag: string; element: CustomElementConstructor } & Omit<CustomCardEntry, "type">> = [
  {
    tag: RIVE_WEATHER_CARD_TAG,
    element: RiveWeatherCard,
    name: "Weatherglass",
    description: "A living weather card: the real sky, rain on the glass, and a 5-day forecast.",
    preview: true,
  },
];

window.customCards = window.customCards ?? [];

for (const { tag, element, ...info } of cards) {
  // Guard against double registration when the resource is loaded twice.
  if (!customElements.get(tag)) customElements.define(tag, element);
  if (!window.customCards.some((c) => c.type === tag)) {
    window.customCards.push({ type: tag, ...info });
  }
}

// The card's earlier type, custom:rive-weather-card, still works (a custom
// element class can only be registered once, hence the subclass). It is
// not offered in the card picker.
if (!customElements.get(LEGACY_WEATHER_CARD_TAG)) {
  customElements.define(LEGACY_WEATHER_CARD_TAG, class extends RiveWeatherCard {});
}

console.info(`%c WEATHERGLASS %c v${VERSION} `, "color:#fff;background:#1d1d1d", "color:#1d1d1d;background:#fff");
