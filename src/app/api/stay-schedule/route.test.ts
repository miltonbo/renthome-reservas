import { beforeEach, expect, it, vi } from "vitest";
import { GET, PATCH } from "./route";

const mocks = vi.hoisted(() => ({
  authorized: vi.fn(), reservation: vi.fn(), reservationUpdate: vi.fn(),
  event: vi.fn(), schedule: vi.fn(), scheduleUpdate: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ getSession: () => Promise.resolve({ userId: 10, role: "user" }) }));
vi.mock("@/lib/ownership", () => ({ canManageProperty: mocks.authorized }));
vi.mock("@/lib/prisma", () => {
  const db = {
    reservation: { findFirst: mocks.reservation, updateMany: mocks.reservationUpdate },
    calendarEvent: { findFirst: mocks.event },
    calendarStaySchedule: { findUnique: mocks.schedule, upsert: mocks.scheduleUpdate },
  };
  return { prisma: { ...db, $transaction: (run: (transaction: typeof db) => unknown) => run(db) } };
});

const property = { checkInTime: "14:00", checkOutTime: "11:00" };
const reservationUrl = "http://localhost/api/stay-schedule?propertyId=2&reservationId=3";
const eventUrl = "http://localhost/api/stay-schedule?propertyId=2&platform=airbnb&uid=sync-1";
const change = (url: string, arrival: string | null, departure: string | null, arrivalAsap?: unknown) =>
  PATCH(new Request(url, { method: "PATCH", body: JSON.stringify({ arrival, departure, arrivalAsap }) }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.authorized.mockResolvedValue(true);
  mocks.reservation.mockResolvedValue({ expectedCheckInTime: null, expectedCheckOutTime: null, property });
  mocks.reservationUpdate.mockResolvedValue({ count: 1 });
  mocks.event.mockResolvedValue({ platform: "airbnb", summary: "Reserved", property });
});

it("reads property defaults and stores custom hours only for the selected confirmed reservation", async () => {
  const existing = await GET(new Request(reservationUrl));
  expect(await existing.json()).toEqual({ arrival: null, departure: null, defaultArrival: "14:00", defaultDeparture: "11:00",
    arrivalAsap: false, canPrioritizeArrival: true });
  expect((await change(reservationUrl, "25:30", null)).status).toBe(400);
  expect((await change(reservationUrl, "14:00", null, "true")).status).toBe(400);
  expect((await change(reservationUrl, "16:00", "10:30")).status).toBe(200);
  expect(mocks.reservationUpdate).toHaveBeenCalledExactlyOnceWith({
    where: { id: 3, propertyId: 2, status: "confirmed" }, data: { expectedCheckInTime: "16:00", expectedCheckOutTime: "10:30", arrivalAsap: false },
  });
});

it("sets and clears arrival priority for the same linked stay through either editor", async () => {
  mocks.reservation.mockResolvedValue({ expectedCheckInTime: "16:00", expectedCheckOutTime: null,
    arrivalAsap: true, platform: "airbnb", linkedEventUid: "sync-1", property });
  mocks.schedule.mockResolvedValue({ arrival: "16:00", departure: null, arrivalAsap: false });
  expect(await (await GET(new Request(reservationUrl))).json()).toMatchObject({ arrivalAsap: false });
  expect((await change(reservationUrl, "16:00", null, true)).status).toBe(200);
  expect(mocks.reservationUpdate).toHaveBeenCalledWith(expect.objectContaining({
    data: { expectedCheckInTime: "16:00", expectedCheckOutTime: null, arrivalAsap: true },
  }));
  expect(mocks.scheduleUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
    update: { arrival: "16:00", departure: null, arrivalAsap: true },
  }));
  expect((await change(eventUrl, "16:00", null, false)).status).toBe(200);
  expect(mocks.scheduleUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
    update: { arrival: "16:00", departure: null, arrivalAsap: false },
  }));
});

it("stores iCal hours by stable UID and rejects blocks and properties outside the user's scope", async () => {
  expect((await change(eventUrl, null, "12:00")).status).toBe(200);
  expect(mocks.scheduleUpdate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    where: { propertyId_platform_uid: { propertyId: 2, platform: "airbnb", uid: "sync-1" } },
  }));
  mocks.event.mockResolvedValue({ platform: "airbnb", summary: "Not available", property });
  expect((await change(eventUrl, "12:00", null)).status).toBe(404);
  mocks.authorized.mockResolvedValue(false);
  expect((await change(reservationUrl, "12:00", null)).status).toBe(404);
  expect(mocks.reservationUpdate).not.toHaveBeenCalled();
});
