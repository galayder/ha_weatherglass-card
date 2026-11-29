import { RuntimeLoader } from "@rive-app/webgl2";
import { assetUrl } from "./assets";

// The build copies rive.wasm and rive_fallback.wasm next to weatherglass-card.js
// (see vite.config.ts), so the engine is served by Home Assistant itself
// instead of a CDN. Must run before any Rive instance is created.
RuntimeLoader.setWasmUrl(assetUrl("rive.wasm"));
RuntimeLoader.setWasmFallbackUrl(assetUrl("rive_fallback.wasm"));
