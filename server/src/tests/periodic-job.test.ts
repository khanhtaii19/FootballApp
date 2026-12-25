import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startPeriodicJob } from "../jobs/periodic.js";
import { getSeriesHorizonWeeks } from "../lib/booking-limits.js";

describe("startPeriodicJob", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("runs on start, then every interval, until stopped", async () => {
    const run = vi.fn(async () => 1);
    const stop = startPeriodicJob({ name: "thử", intervalMs: 1000, run });

    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(run).toHaveBeenCalledTimes(3);

    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("can skip the immediate run", async () => {
    const run = vi.fn(async () => 1);
    const stop = startPeriodicJob({
      name: "thử",
      intervalMs: 1000,
      run,
      runOnStart: false,
    });

    await vi.advanceTimersByTimeAsync(500);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(600);
    expect(run).toHaveBeenCalledTimes(1);
    stop();
  });

  it("logs the summary only when there is something to report", async () => {
    const results = [0, 3];
    const run = vi.fn(async () => results.shift() ?? 0);
    const stop = startPeriodicJob({
      name: "thử",
      intervalMs: 1000,
      run,
      summarize: (n) => (n > 0 ? `đã xử lý ${n}` : null),
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(console.log).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(console.log).toHaveBeenCalledWith("đã xử lý 3");
    stop();
  });

  it("logs a failure with the job name and keeps running", async () => {
    const run = vi
      .fn<() => Promise<number>>()
      .mockRejectedValueOnce(new Error("hỏng"))
      .mockResolvedValue(1);
    const stop = startPeriodicJob({ name: "gửi email", intervalMs: 1000, run });

    await vi.advanceTimersByTimeAsync(0);
    expect(console.error).toHaveBeenCalledWith(
      "❌ Lỗi job gửi email:",
      expect.any(Error)
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    stop();
  });

  it("never runs two rounds at once", async () => {
    let finish: () => void = () => {};
    const run = vi.fn(
      () => new Promise<number>((resolve) => (finish = () => resolve(0)))
    );
    const stop = startPeriodicJob({ name: "thử", intervalMs: 1000, run });

    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe("getSeriesHorizonWeeks", () => {
  const original = process.env.SERIES_HORIZON_WEEKS;
  afterEach(() => {
    if (original === undefined) delete process.env.SERIES_HORIZON_WEEKS;
    else process.env.SERIES_HORIZON_WEEKS = original;
  });

  it("defaults to 4 weeks and accepts 1 to 12", () => {
    delete process.env.SERIES_HORIZON_WEEKS;
    expect(getSeriesHorizonWeeks()).toBe(4);
    process.env.SERIES_HORIZON_WEEKS = "8";
    expect(getSeriesHorizonWeeks()).toBe(8);
  });

  it.each(["0", "13", "2.5", "abc", ""])("falls back to 4 for %j", (value) => {
    process.env.SERIES_HORIZON_WEEKS = value;
    expect(getSeriesHorizonWeeks()).toBe(4);
  });
});
