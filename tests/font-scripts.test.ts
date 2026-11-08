import { expect, test } from "vitest";
import { fallbackFontsFor } from "../src/fonts/scripts";
import { fallbackFontUrl } from "../src/fonts/font-loader";

test("latin, cyrillic, greek and vietnamese need nothing", () => {
  expect(fallbackFontsFor("Cloudy Хмарно Ελλάδα Hà Nội 3.9 °C", "en")).toEqual([]);
});

test("mixed scripts, stable order, no duplicates", () => {
  expect(fallbackFontsFor("שלום مرحبا שלום", "en")).toEqual(["arabic", "hebrew"]);
});

test("indic and southeast asian scripts", () => {
  expect(fallbackFontsFor("नमस्ते", "en")).toEqual(["devanagari"]);
  expect(fallbackFontsFor("สวัสดี", "en")).toEqual(["thai"]);
  expect(fallbackFontsFor("გამარჯობა", "en")).toEqual(["georgian"]);
});

test("han follows language", () => {
  expect(fallbackFontsFor("東京", "en")).toEqual(["sc"]);
  expect(fallbackFontsFor("東京", "ja")).toEqual(["jp"]);
  expect(fallbackFontsFor("東京", "zh-Hant")).toEqual(["tc"]);
  expect(fallbackFontsFor("東京", "zh-TW")).toEqual(["tc"]);
  expect(fallbackFontsFor("東京", "ko")).toEqual(["kr"]);
  expect(fallbackFontsFor("東京です", "en")).toEqual(["jp"]);
});

test("hangul", () => {
  expect(fallbackFontsFor("서울", "en")).toEqual(["kr"]);
});

test("url is pinned and encoded", () => {
  expect(fallbackFontUrl("sc")).toBe(
    "https://cdn.jsdelivr.net/gh/google/fonts@5bb28733cec313b63fbd415b574b5ae35c8aa8b8/ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf",
  );
  expect(fallbackFontUrl("arabic")).toBe(
    "https://cdn.jsdelivr.net/gh/google/fonts@5bb28733cec313b63fbd415b574b5ae35c8aa8b8/ofl/notosansarabic/NotoSansArabic%5Bwdth,wght%5D.ttf",
  );
});
