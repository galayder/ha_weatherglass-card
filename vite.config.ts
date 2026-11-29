import { createHash } from "node:crypto";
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
const ASSET_FILES: Record<string, string> = {
    "rive.wasm": require.resolve("@rive-app/webgl2/rive.wasm"),
    "rive_fallback.wasm": require.resolve("@rive-app/webgl2/rive_fallback.wasm"),
    "weather.riv": resolve(import.meta.dirname, "rives/compiled/weather.riv"),
    "fonts/Roboto.ttf": resolve(import.meta.dirname, "rives/source/weather/fonts/Roboto.ttf"),
};

/** Short content hash per asset, used as the `?v=` cache-buster (src/assets.ts). */
function assetHashes(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(ASSET_FILES).map(([name, source]) => [
      name,
      createHash("sha256").update(readFileSync(source)).digest("hex").slice(0, 10),
    ]),
  );
}

const CONTENT_TYPES: Record<string, string> = { wasm: "application/wasm", riv: "application/octet-stream", ttf: "font/ttf" };

function riveAssets(): Plugin {
  const files = ASSET_FILES;
  return {
    name: "rive-assets",
    // Dev server (npm run dev:page): the card resolves these files next to
    // src/assets.ts, i.e. /src/<file>. Read fresh on every request and never
    // cached, so `npm run rive:build` + reload shows the new animation.
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "").split("?")[0];
        const source = path.startsWith("/src/") ? files[path.slice("/src/".length)] : undefined;
        if (!source) return next();
        res.setHeader("Content-Type", CONTENT_TYPES[path.split(".").pop() ?? ""] ?? "application/octet-stream");
        res.setHeader("Cache-Control", "no-store");
        res.end(readFileSync(source));
      });
    },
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
  define: { __ASSET_HASHES__: JSON.stringify(assetHashes()) },
  plugins: [riveAssets()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    target: "es2022",
    lib: {
      entry: resolve(import.meta.dirname, "src/index.ts"),
      formats: ["es"],
      fileName: () => "weatherglass-card.js",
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
