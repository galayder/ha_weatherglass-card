import { expect, test } from "vitest";
import { inkColors, LevelFade } from "../src/weather/ink";

const lum = (c: number) => {
  const ch = [(c >>> 16) & 0xff, (c >>> 8) & 0xff, c & 0xff].map((v) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
};
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

test("text takes the background's hue, keeping strong contrast", () => {
  const blueDay = 0x699bd0;
  const golden = 0xb48375;
  const darkOnBlue = inkColors({ darkness: 1, tint: blueDay }).text;
  const darkOnGold = inkColors({ darkness: 1, tint: golden }).text;
  // A deep blue on a blue sky, a deep warm tone at golden hour.
  expect(darkOnBlue & 0xff).toBeGreaterThan((darkOnBlue >>> 16) & 0xff);
  expect((darkOnGold >>> 16) & 0xff).toBeGreaterThan(darkOnGold & 0xff);
  expect(contrast(lum(darkOnBlue), lum(blueDay))).toBeGreaterThan(4);
  const light = inkColors({ darkness: 0, tint: 0x1a2847 }).text;
  expect(lum(light)).toBeGreaterThan(0.75);
  expect(light).not.toBe(0xffffffff);
  expect(contrast(lum(light), lum(0x1a2847))).toBeGreaterThan(10);
});

test("the halo is faint: a shadow behind light text, a glow behind dark", () => {
  const behindLight = inkColors({ darkness: 0, tint: 0x699bd0 }).halo;
  const behindDark = inkColors({ darkness: 1, tint: 0x699bd0 }).halo;
  expect(behindLight >>> 24).toBeLessThan(0x40);
  expect(behindDark >>> 24).toBeLessThan(0x40);
  expect(lum(behindLight & 0xffffff)).toBeLessThan(lum(behindDark & 0xffffff));
});

test("level fade writes the first value at once, then eases to new ones", () => {
  const written: number[] = [];
  const queue: ((now: number) => void)[] = [];
  const fade = new LevelFade((v) => written.push(v), 800, (step) => queue.push(step), () => {});
  fade.to(0);
  expect(written).toEqual([0]);
  fade.to(1);
  for (const now of [0, 400, 800]) queue.shift()!(now);
  expect(written[1]).toBe(0);
  expect(written[2]).toBeCloseTo(0.5);
  expect(written[3]).toBe(1);
  expect(queue).toHaveLength(0);
});

test("repeating the same target does not restart a running fade", () => {
  const written: number[] = [];
  const queue: ((now: number) => void)[] = [];
  const fade = new LevelFade((v) => written.push(v), 800, (step) => queue.push(step), () => {});
  fade.to(1);
  fade.to(0);
  queue.shift()!(0);
  queue.shift()!(400);
  fade.to(0); // the card re-applies its values mid-fade
  expect(queue).toHaveLength(1);
  queue.shift()!(800);
  expect(written.at(-1)).toBe(0);
});

test("the default scheduler uses the browser's animation frames", () => {
  const calls: unknown[] = [];
  const g = globalThis as unknown as { requestAnimationFrame: unknown; cancelAnimationFrame: unknown };
  const saved = [g.requestAnimationFrame, g.cancelAnimationFrame];
  // Like the real one, refuse to run with a foreign `this`.
  g.requestAnimationFrame = function (this: unknown, step: unknown) {
    if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
    calls.push(step);
    return 1;
  };
  g.cancelAnimationFrame = () => {};
  try {
    const fade = new LevelFade(() => {});
    fade.to(0);
    expect(() => fade.to(1)).not.toThrow();
    expect(calls).toHaveLength(1);
  } finally {
    [g.requestAnimationFrame, g.cancelAnimationFrame] = saved;
  }
});
