import { afterEach, beforeEach, expect, test, vi } from "vitest";

const riveMock = vi.hoisted(() => ({
  decodeFont: vi.fn(async (bytes: Uint8Array) => ({ bytes, nativeFont: {}, unref: () => undefined })),
  fallbackCallback: undefined as undefined | ((glyph: number, weight: number) => unknown),
}));

vi.mock("@rive-app/webgl2", () => ({
  decodeFont: riveMock.decodeFont,
  RiveFont: {
    setFallbackFontCallback: (cb: (glyph: number, weight: number) => unknown) => {
      riveMock.fallbackCallback = cb;
    },
  },
}));

let loader: typeof import("../src/fonts/font-loader");

beforeEach(async () => {
  vi.resetModules();
  riveMock.decodeFont.mockClear();
  riveMock.fallbackCallback = undefined;
  loader = await import("../src/fonts/font-loader");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const okResponse = () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) });

test("same url is fetched once even with concurrent calls", async () => {
  const fetchMock = vi.fn(async () => okResponse());
  vi.stubGlobal("fetch", fetchMock);
  const [a, b] = await Promise.all([loader.loadFont("https://x/a.ttf"), loader.loadFont("https://x/a.ttf")]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(a).toBeDefined();
  expect(a).toBe(b);
  expect(await loader.loadFont("https://x/a.ttf")).toBe(a);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

// Review Focus 5
test("failed download resolves undefined, is retried later, never rejects", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const fetchMock = vi.fn(async () => {
    throw new Error("offline");
  });
  vi.stubGlobal("fetch", fetchMock);
  expect(await loader.loadFont("https://x/a.ttf")).toBeUndefined();
  expect(await loader.loadFont("https://x/a.ttf")).toBeUndefined();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await expect(loader.ensureFallbackFonts(["مرحبا"], "en")).resolves.toBeUndefined();
});

test("http error status counts as a failure", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) })));
  expect(await loader.loadFont("https://x/missing.ttf")).toBeUndefined();
  expect(riveMock.decodeFont).not.toHaveBeenCalled();
});

test("ensureFallbackFonts downloads only needed fonts and exposes them to Rive", async () => {
  const fetchMock = vi.fn(async () => okResponse());
  vi.stubGlobal("fetch", fetchMock);
  await loader.ensureFallbackFonts(["Cloudy", "Київ"], "en");
  expect(fetchMock).not.toHaveBeenCalled();

  await loader.ensureFallbackFonts(["東京", "مرحبا"], "en");
  expect(fetchMock.mock.calls.map((c) => String((c as unknown[])[0]))).toEqual([
    loader.fallbackFontUrl("arabic"),
    loader.fallbackFontUrl("sc"),
  ]);
  const fonts = riveMock.fallbackCallback?.(0x6771, 400);
  expect(Array.isArray(fonts) && fonts.length).toBe(2);
});
