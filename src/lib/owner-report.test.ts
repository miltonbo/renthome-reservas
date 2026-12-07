import { describe, expect, it } from "vitest";
import { averageNight, occupancyPercent, ownerOccupancy, ownerReportBasis, ownerReservationAmounts } from "@/lib/owner-report";

describe("owner report", () => {
  it("counts each occupied night once, separates blocks and excludes Booking advisories", () => {
    const stats = ownerOccupancy({
      rentals: [{ checkIn: "2026-10-30", checkOut: "2026-11-03", totalPrice: 100, priceCurrency: "USD" }],
      events: [
        { startDate: "2026-11-01", endDate: "2026-11-03", platform: "airbnb", summary: "Reserved" },
        { startDate: "2026-11-03", endDate: "2026-11-04", platform: "airbnb", summary: "Blocked" },
        { startDate: "2026-11-05", endDate: "2026-11-07", platform: "booking", summary: "Reserved" },
      ],
      blocks: [{ date: "2026-11-02" }, { date: "2026-11-04" }],
    }, "2026-11-01", "2026-11-07", 12);
    expect(stats).toEqual({ occupied: 2, blocked: 2, free: 2, quoted: 600, pricedNights: 2 });
    expect(occupancyPercent(stats)).toBe(0.5);
    expect(averageNight(stats)).toBe(300);
  });

  it("charges the administration commission after the Booking commission", () => {
    expect(ownerReservationAmounts(0, 84.67, "booking", 6.96, 1500, 1500)).toEqual({
      received: 589.3, booking: 88.4, net: 500.9, administration: 75.14,
    });
  });

  it("uses the declared currency and nightly amount for liquidation only when saved", () => {
    const stay = { nights: 3, lodgingAmount: 510, lodgingCurrency: "BOB", receivedBOB: 51000, receivedUSD: 0 };
    expect(ownerReportBasis(stay)).toEqual({ reservationPrice: 510, currency: "BOB", receivedBOB: 510, receivedUSD: 0, declared: false });
    expect(ownerReportBasis(stay, { nightlyMinor: 2000, currency: "USD" })).toEqual({
      reservationPrice: 60, currency: "USD", receivedBOB: 0, receivedUSD: 60, declared: true,
    });
  });

  it("weights declared rates by nights in historical coverage and includes a saved zero", () => {
    const stats = ownerOccupancy({ rentals: [
      { checkIn: "2026-10-30", checkOut: "2026-11-03", totalPrice: 400, priceCurrency: "USD",
        ownerReportRate: { nightlyMinor: 20000, currency: "BOB" } },
      { checkIn: "2026-11-04", checkOut: "2026-11-05", totalPrice: 100, priceCurrency: "BOB",
        ownerReportRate: { nightlyMinor: 0, currency: "BOB" } },
      { checkIn: "2026-11-05", checkOut: "2026-11-06", totalPrice: 300, priceCurrency: "BOB" },
    ], events: [], blocks: [] }, "2026-11-01", "2026-11-07", 12);
    expect(stats.pricedNights).toBe(4);
    expect(averageNight(stats)).toBe(175);
  });
});
