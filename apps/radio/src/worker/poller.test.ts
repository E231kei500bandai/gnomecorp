import { describe, expect, it } from "vitest";

import { createStates, tick, type Job } from "./poller";

/**
 * The scheduler, tested without a database, a real clock or a real job.
 *
 * These are the properties apps/pay/src/worker/poller.ts does not have. Its tick() is a
 * bare for loop awaiting each job with no timeout and no budget, so the second and third
 * cases below would both hang it indefinitely.
 */

const SEC = 1000;

function fakeClock(start = 1_000_000): { now: () => number; advance: (ms: number) => void } {
  let t = start;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function job(over: Partial<Job> & { name: string }): Job {
  return { everyMs: 0, timeoutMs: 5 * SEC, run: async () => undefined, ...over };
}

describe("tick", () => {
  it("leaves a job alone until its cadence is up", async () => {
    const clock = fakeClock();
    let runs = 0;
    const jobs = [job({ name: "a", everyMs: 60 * SEC, run: async () => void runs++ })];
    const states = createStates(jobs);

    await tick(jobs, states, { now: clock.now });
    expect(runs).toBe(1);

    clock.advance(30 * SEC);
    const second = await tick(jobs, states, { now: clock.now });
    expect(second.started).toEqual([]);
    expect(runs).toBe(1);

    clock.advance(31 * SEC);
    await tick(jobs, states, { now: clock.now });
    expect(runs).toBe(2);
  });

  it("stops waiting on a slow job and runs the ones behind it anyway", async () => {
    const slow = deferred<void>();
    let fastRan = false;
    const jobs = [
      job({ name: "slow", timeoutMs: 20, run: () => slow.promise }),
      job({ name: "fast", run: async () => void (fastRan = true) }),
    ];
    const states = createStates(jobs);

    const report = await tick(jobs, states);

    expect(report.overBudget).toEqual(["slow"]);
    expect(report.finished).toEqual(["fast"]);
    expect(fastRan).toBe(true);

    slow.resolve();
  });

  it("never starts a job that is still running from a previous tick", async () => {
    const slow = deferred<void>();
    let starts = 0;
    const jobs = [
      job({
        name: "slow",
        timeoutMs: 20,
        run: () => {
          starts += 1;
          return slow.promise;
        },
      }),
    ];
    const states = createStates(jobs);

    await tick(jobs, states);
    expect(starts).toBe(1);

    // Due again by cadence, but the first run has not settled. Starting it a second time
    // would put two of the same job on the same rows at once.
    const second = await tick(jobs, states);
    expect(second.busy).toEqual(["slow"]);
    expect(starts).toBe(1);

    slow.resolve();
    await slow.promise;
    // A microtask for the settle handler that clears the in-flight flag.
    await new Promise((r) => setTimeout(r, 0));

    const third = await tick(jobs, states);
    expect(third.started).toEqual(["slow"]);
    expect(starts).toBe(2);
  });

  it("reports a throwing job and carries on to the next one", async () => {
    let laterRan = false;
    const finished: [string, boolean][] = [];
    const jobs = [
      job({
        name: "boom",
        run: async () => {
          throw new Error("kaboom");
        },
      }),
      job({ name: "after", run: async () => void (laterRan = true) }),
    ];
    const states = createStates(jobs);

    const report = await tick(jobs, states, {
      onFinish: (j, ok) => finished.push([j.name, ok]),
    });

    expect(report.finished).toEqual(["boom", "after"]);
    expect(finished).toEqual([
      ["boom", false],
      ["after", true],
    ]);
    expect(laterRan).toBe(true);
  });

  it("defers past the tick deadline and leaves the job due", async () => {
    const clock = fakeClock();
    let bRan = false;
    const jobs = [
      job({ name: "a", run: async () => clock.advance(2 * SEC) }),
      job({ name: "b", run: async () => void (bRan = true) }),
    ];
    const states = createStates(jobs);

    const report = await tick(jobs, states, { now: clock.now, deadlineMs: 1 * SEC });

    expect(report.started).toEqual(["a"]);
    expect(report.deferred).toEqual(["b"]);
    expect(bRan).toBe(false);
    // last is untouched, so the deferred job is still due rather than skipped for a
    // whole cadence.
    expect(states.get("b")?.last).toBe(0);

    const second = await tick(jobs, states, { now: clock.now, deadlineMs: 10 * SEC });
    expect(second.started).toContain("b");
    expect(bRan).toBe(true);
  });
});
