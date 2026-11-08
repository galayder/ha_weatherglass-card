import { expect, test } from "vitest";
import { moonPhase } from "../src/weather/moon";

// Phase: 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter.
// Reference times are published lunar phases (UTC).
const near = (actual: number, expected: number) => {
  const d = Math.abs(actual - expected);
  expect(Math.min(d, 1 - d)).toBeLessThan(0.02);
};

test("new moon", () => near(moonPhase(new Date("2024-01-11T11:57:00Z")), 0));
test("first quarter", () => near(moonPhase(new Date("2024-01-18T03:53:00Z")), 0.25));
test("full moon", () => near(moonPhase(new Date("2024-01-25T17:54:00Z")), 0.5));
test("last quarter", () => near(moonPhase(new Date("2024-02-02T23:18:00Z")), 0.75));
test("full moon years later", () => near(moonPhase(new Date("2026-11-24T14:53:00Z")), 0.5));
test("always in [0, 1)", () => {
  for (let t = 0; t < 60; t++) {
    const p = moonPhase(new Date(Date.UTC(2026, 0, 1) + t * 86400000));
    expect(p).toBeGreaterThanOrEqual(0);
    expect(p).toBeLessThan(1);
  }
});
