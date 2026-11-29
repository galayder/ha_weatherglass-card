import { version as riveVersion } from "@rive-app/webgl2/package.json";

// Files shipped in dist/ next to weatherglass-card.js (rive.wasm, weather.riv,
// fonts/Roboto.ttf) are resolved against this module's own URL, so they work
// wherever HA serves the bundle from (/hacsfiles/…, /local/community/…, /local/…).
// `moduleUrl` is a variable on purpose: Vite would otherwise try to inline
// `new URL("literal", import.meta.url)` as a base64 asset.
const moduleUrl = import.meta.url;

/** Content hashes of the copied assets, injected by vite.config.ts at build time. */
declare const __ASSET_HASHES__: Record<string, string> | undefined;

function versionOf(file: string): string {
  const hashes = typeof __ASSET_HASHES__ !== "undefined" ? __ASSET_HASHES__ : undefined;
  return hashes?.[file] ?? riveVersion;
}

/**
 * URL of a file shipped next to the bundle. The query is the file's content
 * hash, so browsers fetch it again whenever a build changes it.
 */
export function assetUrl(file: string): string {
  return new URL(`${file}?v=${versionOf(file)}`, moduleUrl).href;
}
