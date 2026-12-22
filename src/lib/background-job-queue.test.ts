import { expect, it, vi } from "vitest";
import { queueCalendarPricingJob } from "./background-job-queue";

it("waits for the active job and runs the next job after a failure", async () => {
  const active = Promise.withResolvers<void>();
  const first = queueCalendarPricingJob(() => active.promise);
  const runNext = vi.fn(async () => "finished");
  const next = queueCalendarPricingJob(runNext);
  await Promise.resolve();
  expect(runNext).not.toHaveBeenCalled();

  const firstResult = expect(first).rejects.toThrow("Sync failed");
  active.reject(new Error("Sync failed"));
  await firstResult;
  await expect(next).resolves.toBe("finished");
  expect(runNext).toHaveBeenCalledTimes(1);
});
