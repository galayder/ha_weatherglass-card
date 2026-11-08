import { version as riveVersion } from "@rive-app/webgl2/package.json";

// Files shipped in dist/ next to ha-rive-cards.js (rive.wasm, weather.riv,
// fonts/Roboto.ttf) are resolved against this module's own URL, so they work
// wherever HA serves the bundle from (/hacsfiles/…, /local/community/…, /local/…).
// `moduleUrl` is a variable on purpose: Vite would otherwise try to inline
// `new URL("literal", import.meta.url)` as a base64 asset.
const moduleUrl = import.meta.url;

/** URL of a file shipped next to the bundle. The version query busts caches on runtime upgrades. */
export function assetUrl(file: string): string {
  return new URL(`${file}?v=${riveVersion}`, moduleUrl).href;
}
