import { expect, test } from "vitest";
import { mixRim, rimStyle } from "../src/weather/rim-light";

const alpha = (c: number) => (c >>> 24) & 0xff;
const rgb = (c: number) => [(c >>> 16) & 0xff, (c >>> 8) & 0xff, c & 0xff];

test("daylight rims are crisp white", () => {
  const s = rimStyle(40, true, 0.5);
  expect(rgb(s.color)).toEqual([255, 255, 255]);
  expect(s.blur).toBeCloseTo(0.3);
});

test("evening rims are orange and softer, morning ones peach", () => {
  const evening = rimStyle(3, false, 0.5);
  const morning = rimStyle(3, true, 0.5);
  const day = rimStyle(40, false, 0.5);
  expect(rgb(evening.color)[2]).toBeLessThan(rgb(morning.color)[2]); // more orange
  expect(alpha(evening.color)).toBeLessThan(alpha(day.color));
  expect(evening.blur).toBeGreaterThan(day.blur);
});

test("night rims are faint, blurred, and brighter under a fuller moon", () => {
  const full = rimStyle(-30, false, 1);
  const dark = rimStyle(-30, false, 0);
  expect(alpha(full.color)).toBeGreaterThan(alpha(dark.color));
  expect(alpha(full.color)).toBeLessThan(alpha(rimStyle(40, false, 1).color));
  expect(full.blur).toBeCloseTo(2.2);
});

test("styles blend for easing", () => {
  const a = rimStyle(40, true, 0);
  const b = rimStyle(-30, true, 0);
  expect(mixRim(a, b, 0)).toEqual(a);
  expect(mixRim(a, b, 1)).toEqual(b);
});
