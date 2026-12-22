import { expect, it } from "vitest";
import { rentHomeLaunchQuote, rentHomeMoney } from "./renthome-public";

it("calculates 10% off the public quote independently from the duration discount", () => {
  expect(rentHomeLaunchQuote({ totalMinor: 63_500, floorBobMinor: 50_000, savingsMinor: 1_500 })).toEqual({
    totalMinor: 57_150, floorBobMinor: 50_000, savingsMinor: 1_500, launchSavingsMinor: 6_350,
  });
});

it("limits the launch discount to the room above the floor and formats prices to cents", () => {
  expect(rentHomeLaunchQuote({ totalMinor: 60_000, floorBobMinor: 56_550 })).toMatchObject({
    totalMinor: 56_550, launchSavingsMinor: 3_450,
  });
  expect(rentHomeLaunchQuote({ totalMinor: 60_000, floorBobMinor: null }).launchSavingsMinor).toBe(0);
  expect(rentHomeMoney(56_550)).toBe("Bs 565,50");
});
