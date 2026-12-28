import { beforeEach, expect, it, vi } from "vitest";
import { sendSiteRepairNotices } from "./site-repair-notices";

const mocks = vi.hoisted(() => ({
  reports: vi.fn(), claim: vi.fn(), turnovers: vi.fn(), notify: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: { damageReport: { findMany: mocks.reports, updateMany: mocks.claim } } }));
vi.mock("@/lib/renthome", () => ({ rentHomeOwner: () => 1 }));
vi.mock("@/lib/renthome-push", () => ({ notifyRentHome: mocks.notify, pushConfig: () => true }));
vi.mock("@/lib/renthome-turnovers", () => ({ listTurnovers: mocks.turnovers }));

beforeEach(() => vi.resetAllMocks());

it("sends a report link during the morning before checkout, with one notice per report per day", async () => {
  const now = new Date("2026-12-11T11:10:00Z");
  mocks.reports.mockResolvedValue([
    { id: 4, authorId: 8, propertyId: 12, property: { name: "Sky Elite 528" } },
    { id: 5, authorId: 8, propertyId: 15, property: { name: "Sky Elite 406" } },
  ]);
  mocks.turnovers.mockResolvedValue([
    { id: 12, occupancy: "checkout-pending" },
    { id: 15, occupancy: "arrival-pending" },
  ]);
  mocks.claim.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

  await sendSiteRepairNotices(new Date("2026-12-11T10:50:00Z"));
  expect(mocks.reports).not.toHaveBeenCalled();
  await sendSiteRepairNotices(now);
  await sendSiteRepairNotices(now);

  expect(mocks.claim).toHaveBeenCalledTimes(2);
  expect(mocks.claim).toHaveBeenCalledWith({
    where: expect.objectContaining({
      id: 4, siteRepairCheckoutDate: null,
      OR: [{ siteRepairNotifiedDate: null }, { siteRepairNotifiedDate: { not: "2026-12-11" } }],
    }),
    data: { siteRepairNotifiedDate: "2026-12-11" },
  });
  const message = expect.objectContaining({
    title: "Hoy sale un huésped de Sky Elite 528",
    path: "/dashboard?view=damage&report=4",
  });
  expect(mocks.notify.mock.calls).toEqual([["administrators", message, 12], ["supervisors", message, 12, 8]]);
});
