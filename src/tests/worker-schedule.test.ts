import { afterEach, expect, it, vi } from "vitest";
import { createWakeFunction } from "../lib/processing/worker-schedule";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("stays idle indefinitely and wakes immediately for a new campaign", async () => {
  vi.useFakeTimers();
  const check = vi.fn(async (): Promise<number | null> => null);
  const wake = createWakeFunction(check);
  await wake();
  await vi.advanceTimersByTimeAsync(86_400_000);
  expect(check).toHaveBeenCalledTimes(1);
  await wake();
  expect(check).toHaveBeenCalledTimes(2);
});

it("interrupts a scheduled retry for new work and replaces the old timer", async () => {
  vi.useFakeTimers();
  const check = vi.fn(async (): Promise<number | null> => null)
    .mockResolvedValueOnce(60000).mockResolvedValueOnce(0).mockResolvedValueOnce(50000);
  const wake = createWakeFunction(check);
  await wake();
  await vi.advanceTimersByTimeAsync(10000);
  await wake();
  await vi.advanceTimersByTimeAsync(49999);
  expect(check).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(check).toHaveBeenCalledTimes(4);
  expect(vi.getTimerCount()).toBe(0);
});

it("coalesces starts during an in-flight empty check without losing the wakeup", async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const check = vi.fn(async (): Promise<number | null> => null)
    .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(null); }));
  const wake = createWakeFunction(check);
  const first = wake();
  await wake();
  await wake();
  expect(check).toHaveBeenCalledTimes(1);
  finish();
  await first;
  await vi.advanceTimersByTimeAsync(0);
  expect(check).toHaveBeenCalledTimes(2);
});

it("backs off after database failures and stops after a successful empty check", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const check = vi.fn(async () => null).mockRejectedValueOnce(Error()).mockRejectedValueOnce(Error());
  await createWakeFunction(check)();
  await vi.advanceTimersByTimeAsync(5999);
  expect(check).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(check).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});
