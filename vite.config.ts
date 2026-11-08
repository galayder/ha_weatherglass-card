import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

const require = createRequire(import.meta.url);

/**
 * Copies runtime assets next to the bundle so Home Assistant serves them
 * itself (see src/assets.ts): the Rive engine (.wasm), the cards' .riv files
 * and the Roboto font (Rive can't read HA's WOFF2 fonts).
 */
function riveAssets(): Plugin {
  const files: Record<string, string> = {
    "rive.wasm": require.resolve("@rive-app/webgl2/rive.wasm"),
    "rive_fallback.wasm": require.resolve("@rive-app/webgl2/rive_fallback.wasm"),
    "weather.riv": resolve(import.meta.dirname, "rives/compiled/weather.riv"),
    "fonts/Roboto.ttf": resolve(import.meta.dirname, "rives/source/weather/fonts/Roboto.ttf"),
  };
  return {
    name: "rive-assets",
    buildStart() {
      for (const source of Object.values(files)) this.addWatchFile(source);
    },
    generateBundle() {
      for (const [fileName, source] of Object.entries(files)) {
        this.emitFile({ type: "asset", fileName, source: readFileSync(source) });
      }
    },
  };
}

export default defineConfig({
  plugins: [riveAssets()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    target: "es2022",
    lib: {
      entry: resolve(import.meta.dirname, "src/index.ts"),
      formats: ["es"],
      fileName: () => "ha-rive-cards.js",
    },
    rolldownOptions: {
      // Home Assistant loads one file, so bundle everything (lit, rive) into it.
      external: [],
      output: {
        codeSplitting: false,
      },
    },
  },
});
