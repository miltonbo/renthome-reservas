// Next.js can load the same server module through different route bundles.
const processJobs = globalThis as typeof globalThis & {
  deptosboCalendarPricingQueue?: Promise<void>;
};

export function queueCalendarPricingJob<Result>(run: () => Promise<Result>): Promise<Result> {
  const result = (processJobs.deptosboCalendarPricingQueue ?? Promise.resolve()).then(run);
  processJobs.deptosboCalendarPricingQueue = result.then(() => {}, () => {});
  return result;
}
