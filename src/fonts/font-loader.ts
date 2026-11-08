import { decodeFont, RiveFont } from "@rive-app/webgl2";
import { assetUrl } from "../assets";
import { FALLBACK_FONT_PATHS, fallbackFontsFor, type FallbackFontId } from "./scripts";

export type LoadedFont = Awaited<ReturnType<typeof decodeFont>>;

/** Google Fonts repository at a pinned commit, so files can't change underneath. */
const FONTS_CDN = "https://cdn.jsdelivr.net/gh/google/fonts@5bb28733cec313b63fbd415b574b5ae35c8aa8b8/";

/** Primary font, shipped in dist/ (Rive can't read HA's WOFF2 fonts). */
export const ROBOTO_URL = assetUrl("fonts/Roboto.ttf");

export function fallbackFontUrl(id: FallbackFontId): string {
  return FONTS_CDN + FALLBACK_FONT_PATHS[id].split("/").map(encodeURIComponent).join("/").replace(/%2C/g, ",");
}

// Page-wide caches, shared by every card.
const fonts = new Map<string, Promise<LoadedFont | undefined>>();
const warned = new Set<string>();
const fallbacks = new Map<FallbackFontId, LoadedFont>();
let fallbackHookInstalled = false;

/**
 * Downloads and decodes a TTF/OTF once per page. Concurrent and later calls
 * share the result. A failure resolves to undefined and is not cached, so a
 * later call retries.
 */
export function loadFont(url: string): Promise<LoadedFont | undefined> {
  let pending = fonts.get(url);
  if (!pending) {
    pending = fetchAndDecode(url).catch((err: unknown) => {
      fonts.delete(url);
      if (!warned.has(url)) {
        warned.add(url);
        console.warn(`ha-rive-cards: could not load font ${url}`, err);
      }
      return undefined;
    });
    fonts.set(url, pending);
  }
  return pending;
}

async function fetchAndDecode(url: string): Promise<LoadedFont> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return decodeFont(new Uint8Array(await response.arrayBuffer()));
}

/**
 * Makes sure every script used in `texts` has a fallback font loaded and
 * offered to Rive before the text is shaped. Never rejects; missing fonts
 * just leave those glyphs blank.
 */
export async function ensureFallbackFonts(texts: string[], language: string): Promise<void> {
  const needed = fallbackFontsFor(texts.join(" "), language).filter((id) => !fallbacks.has(id));
  if (needed.length === 0) return;
  installFallbackHook();
  const loaded = await Promise.all(needed.map((id) => loadFont(fallbackFontUrl(id))));
  needed.forEach((id, i) => {
    const font = loaded[i];
    if (font) fallbacks.set(id, font);
  });
}

function installFallbackHook(): void {
  if (fallbackHookInstalled) return;
  fallbackHookInstalled = true;
  // Rive asks for fallbacks when the primary font lacks a glyph and tries them in order.
  RiveFont.setFallbackFontCallback(() => {
    const list = [...fallbacks.values()];
    return list.length ? list : null;
  });
}
