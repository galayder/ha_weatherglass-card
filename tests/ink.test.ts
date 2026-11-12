import { expect, test } from "vitest";
import { inkColors, LevelFade } from "../src/weather/ink";

test("ink colours run from white to dark slate", () => {
  expect(inkColors(0)).toEqual({ text: 0xffffffff, muted: 0xd9ffffff, halo: 0x66000000 });
  expect(inkColors(1)).toEqual({ text: 0xff1a2230, muted: 0xc21a2230, halo: 0x73ffffff });
  const half = inkColors(0.5).text;
  expect((half >>> 16) & 0xff).toBe(Math.round((0xff + 0x1a) / 2));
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
