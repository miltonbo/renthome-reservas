import { describe, expect, it } from "vitest";
import { ownerLodgingPaidInBobMinor } from "./owner-report-lodging";
import { ownerReportBasis, roundReportMoney } from "./owner-report";

const movement = (id: number, amountMinor: number, type = "lodging", currency = "BOB") =>
  ({ id, amountMinor, type, currency });
const booking = { totalPrice: 99.36, priceCurrency: "USD", settledManuallyAt: "2026-12-24T14:26:14Z" };

describe("lodging collected in BOB for the owner report", () => {
  it("uses the exact BOB total and only rounds the displayed nightly average", () => {
    const paid = ownerLodgingPaidInBobMinor({ ...booking, moneyMovements: [movement(1, 116_500)] });
    expect(paid).toBe(116_500);
    const report = ownerReportBasis({ nights: 3, lodgingAmount: paid! / 100, lodgingCurrency: "BOB", receivedBOB: paid!, receivedUSD: 0 });
    expect(report).toMatchObject({ reservationPrice: 1165, currency: "BOB" });
    expect(roundReportMoney(report.reservationPrice / 3)).toBe(388.33);
  });

  it("uses net lodging and excludes parking, guarantees and extras", () => {
    const moneyMovements = [movement(1, 60_000), movement(2, 60_000), movement(3, -3_500, "refund"),
      movement(4, 20_000, "guarantee"), movement(5, 5_000, "parking"), movement(6, 1_000, "additional")];
    expect(ownerLodgingPaidInBobMinor({ ...booking, moneyMovements })).toBe(116_500);
    expect(ownerLodgingPaidInBobMinor({ ...booking, guaranteeAmount: 200, moneyMovements: [movement(1, 136_500)] })).toBe(116_500);
  });

  it("preserves the original basis for partial or mixed-currency payments", () => {
    const moneyMovements = [movement(1, 20_000)];
    expect(ownerLodgingPaidInBobMinor({ ...booking, settledManuallyAt: null, moneyMovements })).toBeNull();
    expect(ownerLodgingPaidInBobMinor({ ...booking, moneyMovements: [...moneyMovements, movement(2, 5_000, "lodging", "USD")] })).toBeNull();
    expect(ownerLodgingPaidInBobMinor({ ...booking, moneyMovements: [movement(1, 20_000, "additional")] })).toBeNull();
  });
});
