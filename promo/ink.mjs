// Text colours and the light's elevation for each scene state of the promo
// film, computed by the card's own code (as rive-weather-card.ts does).
// Usage: node promo/ink.mjs '<json array of {condition, elevation, fog, cover}>' (or @file)
import { createServer } from "vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
// The states as JSON, or as @file holding it.
const arg = process.argv[2];
const states = JSON.parse(arg.startsWith("@") ? readFileSync(arg.slice(1), "utf8") : arg);
const vite = await createServer({ root: ROOT, logLevel: "error", server: { middlewareMode: true }, appType: "custom" });
try {
  const { lightElevation, backgroundLuminance, backgroundColor } = await vite.ssrLoadModule("/src/weather/values.ts");
  const { inkColors } = await vite.ssrLoadModule("/src/weather/ink.ts");
  const hex = (n) => (n >>> 0).toString(16).toUpperCase().padStart(8, "0");
  console.log(JSON.stringify(states.map((s) => {
    const light = lightElevation(s.elevation, s.condition, s.cover);
    const ink = inkColors({
      darkness: backgroundLuminance(s.condition, light, s.fog) >= 0.215 ? 1 : 0,
      tint: backgroundColor(s.condition, light, s.fog),
    });
    return { light, text: hex(ink.text), muted: hex(ink.muted), halo: hex(ink.halo) };
  })));
} finally {
  await vite.close();
}
