import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

// Final review #10, hit in practice: a rebuilt weather.riv kept its URL, so
// browsers served the cached old file. URLs must change when the file does.
test("asset URLs carry the build's content hash for that file", async () => {
  vi.stubGlobal("__ASSET_HASHES__", { "weather.riv": "abc123", "fonts/Roboto.ttf": "def456" });
  const { assetUrl } = await import("../src/assets");
  expect(assetUrl("weather.riv")).toMatch(/\/weather\.riv\?v=abc123$/);
  expect(assetUrl("fonts/Roboto.ttf")).toMatch(/\/fonts\/Roboto\.ttf\?v=def456$/);
});

test("files without a hash fall back to the Rive runtime version", async () => {
  vi.stubGlobal("__ASSET_HASHES__", {});
  const { assetUrl } = await import("../src/assets");
  expect(assetUrl("rive.wasm")).toMatch(/\/rive\.wasm\?v=\d+\.\d+\.\d+$/);
});

test("the build hashes every copied asset, the engine included", async () => {
  const { assetUrl } = await import("../src/assets");
  for (const file of ["rive.wasm", "rive_fallback.wasm", "weather.riv", "fonts/Roboto.ttf"]) {
    expect(assetUrl(file)).toMatch(/\?v=[0-9a-f]{10}$/);
  }
});
