import { expect, it, vi } from "vitest";
import { cleaningReportRange, loadCleaningReport } from "./renthome-cleaning-report";

const { records, assignments, manual } = vi.hoisted(() => ({ records: vi.fn(), assignments: vi.fn(), manual: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: { cleaningRecord: { findMany: records }, cleaningWorkAssignment: { findMany: assignments }, rentHomeManualCleaning: { findMany: manual } },
}));

it("builds Monday-to-Sunday weeks and whole months across years", () => {
  expect(cleaningReportRange("2027-01-01", "week")).toEqual({ start: "2026-12-28", end: "2027-01-04" });
  expect(cleaningReportRange("2026-12-22", "month")).toEqual({ start: "2026-12-01", end: "2027-01-01" });
});

it("counts completed cleanings by actual completion time and keeps unknown cleaners separate", async () => {
  const doneAt = new Date("2026-11-30T05:30:00Z");
  records.mockResolvedValue([
    { propertyId: 1, date: "2026-11-29", doneAt, property: { name: "A" } },
    { propertyId: 2, date: "2026-11-30", doneAt, property: { name: "B" } },
  ]);
  assignments.mockResolvedValue([{ propertyId: 1, date: "2026-11-29", cleaner: { id: 3, name: "Ana Perez" } }]);
  manual.mockResolvedValue([{ id: "manual", propertyId: 1, date: "2026-11-29", completedAt: doneAt,
    property: { name: "A" }, cleaner: { id: 3, name: "Ana Perez" } }]);
  expect(await loadCleaningReport(42, "2026-11-30", "week")).toMatchObject({
    total: 3, unassigned: 1, properties: 2,
    people: [{ id: 3, name: "Ana Perez", cleanings: 2, properties: 1 }],
    detail: [{ property: "A", cleaner: { id: 3 } }, { property: "A", manual: true, cleaner: { id: 3 } }, { property: "B", cleaner: null }],
  });
  expect(records.mock.calls[0][0].where).toMatchObject({
    property: { userId: 42 }, status: "done",
    doneAt: { gte: new Date("2026-11-30T04:00:00Z"), lt: new Date("2026-12-07T04:00:00Z") },
  });
});
