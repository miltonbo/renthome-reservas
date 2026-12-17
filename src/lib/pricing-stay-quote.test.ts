import { describe, expect, it } from "vitest";
import { calculateCalendarStayQuote, calculateStayQuote, nightlyFloorBobMinor, type QuotePolicy } from "./pricing-stay-quote";
import { netMinorAfterDeductions } from "./pricing";

const direct: QuotePolicy = {
  propertyId: 1,
  channel: "direct",
  commissionBps: 0,
  floorBobMinor: 26_500,
  monthlyFloorBobMinor: 505_000,
  isRentHome: true,
  promotions: [],
};

function quote(nights: number, priceMinor: number, policy = direct, reasons = "") {
  return calculateStayQuote({
    policy,
    nightly: Array.from({ length: nights }, () => ({ date: "2026-11-29", priceMinor, reasons })),
    today: "2026-11-27",
    bobPerUsd: 11.75,
    gapPremiumBobMinor: 5_000,
  });
}

describe("calendar stay quotes", () => {
  it("adds the direct single-night premium once and keeps the Sky Tower bounds", () => {
    const config = { policies: [direct], today: "2026-11-27", bobPerUsd: 11.75, gapPremiumBobMinor: 5_000 };
    const row = { date: "2026-11-29", priceMinor: 29_000, reasons: "" };
    expect(calculateCalendarStayQuote([row], direct, config, { premiumSingleNight: true }).totalMinor).toBe(34_000);
    expect(calculateCalendarStayQuote([{ ...row, priceMinor: 31_500, reasons: "hueco de una noche" }], direct, config, { premiumSingleNight: true }).totalMinor).toBe(31_500);
    expect(calculateCalendarStayQuote([row], { ...direct, skyTowerDirect: true }, config, { premiumSingleNight: true }).totalMinor).toBe(45_000);
  });
  it("enforces both Sky Tower direct ranges, including long stays", () => {
    const tower = { ...direct, floorBobMinor: 33_000, monthlyFloorBobMinor: null, skyTowerDirect: true };
    expect(quote(1, 30_000, tower, "hueco de una noche").totalMinor).toBe(45_000);
    expect(quote(1, 55_000, tower).totalMinor).toBe(60_000);
    expect(quote(2, 65_000, tower).totalMinor).toBe(100_000);
    expect(quote(28, 30_000, tower).totalMinor).toBe(924_000);
  });
  it.each([
    [6, 159_000, 0],
    [7, 174_370, 11_130],
    [28, 505_006, 236_994],
  ])("applies the direct calendar floor and length rules to %i nights", (nights, totalMinor, savingsMinor) => {
    const nightly = Array.from({ length: nights }, () => ({ date: "2026-12-02", priceMinor: 22_000, reasons: "" }));
    expect(calculateCalendarStayQuote(nightly, direct, {
      policies: [direct], today: "2026-11-27", bobPerUsd: 11.75, gapPremiumBobMinor: 5_000,
    })).toMatchObject({ totalMinor, savingsMinor });
  });

  it("raises low nightly floors and keeps higher property floors", () => {
    expect(nightlyFloorBobMinor({ floorCurrency: "BOB", floorMinor: 25_000 }, 11.75, true)).toBe(26_500);
    expect(nightlyFloorBobMinor({ floorCurrency: "USD", floorMinor: 2_500 }, 11.75, true)).toBe(29_375);
    expect(nightlyFloorBobMinor({ floorCurrency: "BOB", floorMinor: 25_000 }, 11.75, false)).toBe(25_000);
  });

  it("allows seven nights below the short-stay floor and caps the effective discount", () => {
    expect(quote(6, 30_000).savingsMinor).toBe(0);
    expect(quote(7, 30_000, direct, "alta disponibilidad del portafolio").savingsMinor).toBe(16_800);
    expect(quote(7, 26_500)).toMatchObject({ totalMinor: 174_370, savingsMinor: 11_130 });
    expect(quote(1, 26_500, direct, "hueco de una noche").totalMinor).toBe(31_500);
  });

  it("reduces the weekly discount for high-demand dates and units with tighter economics", () => {
    expect(quote(8, 26_500, direct, "feriado o evento de mercado").savingsMinor).toBe(6_360);
    expect(quote(8, 26_500, direct, "inventario casi agotado de propiedades comparables").savingsMinor).toBe(6_360);
    const tighter = { ...direct, monthlyFloorBobMinor: 715_000 };
    expect(quote(7, 26_500, tighter, "alta disponibilidad del portafolio").savingsMinor)
      .toBeLessThan(quote(7, 26_500, direct, "alta disponibilidad del portafolio").savingsMinor);
  });

  it("can quote the eight-night Sky Elite 406 selection below Bs 265 per night", () => {
    const result = calculateStayQuote({
      policy: direct,
      nightly: Array.from({ length: 8 }, (_, index) => ({
        date: "2026-11-29",
        priceMinor: index === 6 ? 27_695 : 26_500,
        reasons: index === 6 ? "feriado o evento de mercado" : "alta disponibilidad del portafolio",
      })),
      today: "2026-11-27",
      bobPerUsd: 11.75,
      gapPremiumBobMinor: 5_000,
    });
    expect(result).toMatchObject({ totalMinor: 206_800, savingsMinor: 6_395 });
  });

  it("uses the monthly floor from the 28th night and protects event dates", () => {
    expect(quote(28, 30_000)).toMatchObject({ floorBobMinor: 505_000 });
    expect(quote(31, 30_000).floorBobMinor).toBe(Math.ceil(505_000 * 29 / 28));
    expect(quote(28, 30_000, direct, "feriado o evento de mercado").savingsMinor).toBeLessThanOrEqual(42_000);
  });

  it("protects the Booking net after commission and applies one length tier", () => {
    const booking: QuotePolicy = {
      ...direct,
      channel: "booking",
      commissionBps: 1_500,
      promotions: [
        { promotionType: "genius", enabled: true, discountBps: 2_000, stackable: true, minNights: 1, minLeadDays: null, maxLeadDays: null },
        { promotionType: "weekly", enabled: true, discountBps: 1_000, stackable: true, minNights: 1, minLeadDays: null, maxLeadDays: null },
        { promotionType: "monthly", enabled: true, discountBps: 1_500, stackable: true, minNights: 1, minLeadDays: null, maxLeadDays: null },
      ],
    };
    expect(quote(6, 4_000, booking).savingsMinor).toBe(0);
    const week = quote(7, 3_500, booking);
    expect(netMinorAfterDeductions(week.totalMinor, [1_500])).toBeGreaterThanOrEqual(Math.ceil(week.floorBobMinor / 11.75));
    expect(quote(7, 5_000, booking, "alta disponibilidad del portafolio").savingsMinor).toBe(2_240);
    expect(quote(28, 4_000, booking).totalMinor).toBe(76_160);
  });
});
