import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RevealScheduler } from "../src/cards/reveal-scheduler";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("reveals immediately when data is ready", () => {
  const fire = vi.fn();
  new RevealScheduler(fire, 1500).request("a", true);
  expect(fire).toHaveBeenCalledWith("a");
});

test("waits, then reveals once, when data is not ready", () => {
  const fire = vi.fn();
  const s = new RevealScheduler(fire, 1500);
  s.request("a", false);
  s.request("a", false);
  vi.advanceTimersByTime(1499);
  expect(fire).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(fire).toHaveBeenCalledTimes(1);
  s.request("a", true);
  expect(fire).toHaveBeenCalledTimes(1);
});

test("data arriving before the wait ends reveals at once and cancels the timer", () => {
  const fire = vi.fn();
  const s = new RevealScheduler(fire, 1500);
  s.request("a", false);
  s.request("a", true);
  vi.advanceTimersByTime(5000);
  expect(fire).toHaveBeenCalledTimes(1);
});

// Final review #3: detaching within the wait must not leave a dead timer that blocks the next reveal.
test("reset during the wait lets the next request schedule a fresh reveal", () => {
  const fire = vi.fn();
  const s = new RevealScheduler(fire, 1500);
  s.request("a", false);
  vi.advanceTimersByTime(500);
  s.reset();
  vi.advanceTimersByTime(5000);
  expect(fire).not.toHaveBeenCalled();
  s.request("b", false);
  vi.advanceTimersByTime(1500);
  expect(fire).toHaveBeenCalledWith("b");
});

test("a new target replaces the old target's pending timer", () => {
  const fire = vi.fn();
  const s = new RevealScheduler(fire, 1500);
  s.request("a", false);
  vi.advanceTimersByTime(1000);
  s.request("b", false);
  vi.advanceTimersByTime(1000);
  expect(fire).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  expect(fire.mock.calls).toEqual([["b"]]);
});
