import { describe, expect, it } from "vitest";
import { rentHomeCanCheckIn, rentHomeCanCheckOut, rentHomeCanOfferSingleNight, rentHomeMinimumNights, rentHomeSingleNightWindow } from "./renthome-availability-calendar";

describe("RentHome property calendar", () => {
  const calendar = {
    minNights: 2,
    maxNights: 365,
    ranges: [{ start: "2026-12-11", end: "2026-12-15" }, { start: "2026-12-19", end: "2026-12-23" }],
  };

  it("only offers arrival when enough consecutive nights remain", () => {
    expect(rentHomeCanCheckIn(calendar, "2026-12-13")).toBe(true);
    expect(rentHomeCanCheckIn(calendar, "2026-12-14")).toBe(false);
    expect(rentHomeCanCheckIn(calendar, "2026-12-18")).toBe(false);
  });

  it("allows checkout at the boundary and disallows crossing a blocked night", () => {
    expect(rentHomeCanCheckOut(calendar, "2026-12-13", "2026-12-14")).toBe(false);
    expect(rentHomeCanCheckOut(calendar, "2026-12-13", "2026-12-15")).toBe(true);
    expect(rentHomeCanCheckOut(calendar, "2026-12-13", "2026-12-19")).toBe(false);
    expect(rentHomeCanCheckOut({ ...calendar, maxNights: 3 }, "2026-12-11", "2026-12-15")).toBe(false);
  });

  it("requires three nights when any occupied night is Christmas or New Year", () => {
    const holiday = { ...calendar, ranges: [{ start: "2026-12-22", end: "2027-01-04" }] };
    expect(rentHomeCanCheckOut(holiday, "2026-12-22", "2026-12-24")).toBe(true);
    expect(rentHomeCanCheckOut(holiday, "2026-12-23", "2026-12-25")).toBe(false);
    expect(rentHomeCanCheckOut(holiday, "2026-12-30", "2027-01-02")).toBe(true);
    expect(rentHomeMinimumNights("2027-01-01", "2027-01-02", 2, true)).toBe(3);
  });

  it("offers one night only for today, including weekends, except holidays", () => {
    expect(rentHomeSingleNightWindow("2026-12-20", "2026-12-20")).toBe(true);
    expect(rentHomeSingleNightWindow("2026-12-19", "2026-12-19")).toBe(true);
    expect(rentHomeSingleNightWindow("2026-12-25", "2026-12-25")).toBe(false);
    expect(rentHomeSingleNightWindow("2026-12-20", "2026-12-19")).toBe(false);
    expect(rentHomeSingleNightWindow("2026-12-20", "2026-12-18")).toBe(false);
    expect(rentHomeSingleNightWindow("2026-12-18", "2026-12-17")).toBe(false);
    const withSingle = { ...calendar, singleNightDates: ["2026-12-14"] };
    expect(rentHomeCanCheckIn(withSingle, "2026-12-14")).toBe(true);
    expect(rentHomeCanCheckOut(withSingle, "2026-12-14", "2026-12-15")).toBe(true);
    expect(rentHomeCanCheckOut({ ...withSingle, minNights: 3 }, "2026-12-14", "2026-12-15")).toBe(false);
  });

  it("excludes Sky Eclipse and requires several comparable free units", () => {
    expect(rentHomeCanOfferSingleNight("Sky Eclipse", 2, 4, 4)).toBe(false);
    expect(rentHomeCanOfferSingleNight("Sky Tower", 2, 1, 1)).toBe(false);
    expect(rentHomeCanOfferSingleNight("Luxe Suites", 2, 2, 7)).toBe(false);
    expect(rentHomeCanOfferSingleNight("Sky Tower", 2, 2, 4)).toBe(true);
  });
});
