import { expect, test } from "vitest";
import { lightPosition, pillLightDirections } from "../src/weather/pill-light";

test("the light follows the arc: left at rise, top centre at noon, right at set", () => {
  expect(lightPosition(400, 282, 0)).toEqual({ x: 22, y: 108 });
  const noon = lightPosition(400, 282, 0.5);
  expect(noon.x).toBeCloseTo(200);
  expect(noon.y).toBeCloseTo(30);
  expect(lightPosition(400, 282, 1).x).toBeCloseTo(378);
});

test("pills face the light: up and left in the morning, up and right in the evening", () => {
  const morning = pillLightDirections(400, 282, 0.1, true);
  const evening = pillLightDirections(400, 282, 0.9, true);
  for (const d of morning) expect(d.y).toBeLessThan(0);
  expect(morning[3].x).toBeLessThan(0); // the right-hand pill looks back left to the light
  expect(evening[0].x).toBeGreaterThan(0);
  for (const d of [...morning, ...evening]) expect(Math.hypot(d.x, d.y)).toBeCloseTo(1);
});

test("without a clear light every pill is lit from above", () => {
  expect(pillLightDirections(400, 282, 0.3, false)).toEqual(Array(4).fill({ x: 0, y: -1 }));
});
