import { describe, expect, it, vi } from "vitest";
import { administrationCheckouts } from "./administration";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

const date = (value: string) => new Date(`${value}T00:00:00Z`);
const stay = (id: number, checkOut: string, extensionOfId: number | null = null) => ({
  id, propertyId: 25, checkOut: date(checkOut), extensionOfId,
  platform: "direct", linkedEventPlatform: null, linkedEventUid: null, extensionOf: null,
});

describe("services at the final checkout", () => {
  it("charges once for a stay with extensions and once for each separate stay", () => {
    const segments = [
      stay(1, "2026-11-17"),
      stay(2, "2026-11-23", 1),
      stay(3, "2026-11-27", 1),
      stay(4, "2026-12-04"),
      stay(5, "2026-12-19", 4),
      stay(6, "2026-11-27"),
    ];
    expect(administrationCheckouts(segments, date("2026-11-01"), date("2026-12-01"), "2026-12-06").map(({ id }) => id)).toEqual([3, 6]);
    expect(administrationCheckouts(segments, date("2026-12-01"), date("2027-01-01"), "2026-12-06")).toEqual([]);
    expect(administrationCheckouts(segments, date("2026-12-01"), date("2027-01-01"), "2026-12-19").map(({ id }) => id)).toEqual([5]);
  });
});
