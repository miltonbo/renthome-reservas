import { expect, it, vi } from "vitest";
import { listTurnovers } from "@/lib/renthome-turnovers";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { property: { findMany } } }));

const date = "2026-11-30";
const reservation = (id: number, from: string, to: string, platform: string, extensionOfId: number | null = null,
  times: { expectedCheckInTime?: string; expectedCheckOutTime?: string } = {}) => ({
  id, checkIn: new Date(from), checkOut: new Date(to), platform, extensionOfId,
  linkedEventRole: null, linkedEventUid: null, ...times,
});

it("reports next guest channel and consecutive nights, and separates arrival-only rooms", async () => {
  const base = { checkInTime: "14:00", checkOutTime: "11:00", calendarEvents: [], calendarStaySchedules: [], cleaningTurnovers: [], cleaningWorkAssignments: [], dateOverrides: [] };
  findMany.mockResolvedValue([
    { ...base, id: 1, name: "A", reservations: [
      reservation(10, "2026-11-28", date, "direct", null, { expectedCheckOutTime: "10:15" }),
      reservation(11, date, "2026-12-02", "airbnb", null, { expectedCheckInTime: "13:00" }),
      reservation(12, "2026-12-02", "2026-12-04", "direct", 11),
    ] },
    { ...base, id: 2, name: "B", reservations: [reservation(21, date, "2026-12-01", "booking")] },
    { ...base, id: 3, name: "C", reservations: [
      reservation(31, "2026-11-28", date, "direct"),
      reservation(32, "2026-12-02", "2026-12-07", "booking"),
    ] },
    { ...base, id: 4, name: "D", reservations: [reservation(41, "2026-11-29", "2026-12-01", "direct")] },
    { ...base, id: 5, name: "E", reservations: [reservation(51, "2026-11-29", "2026-12-01", "direct"),
      reservation(52, "2026-12-01", "2026-12-04", "direct", 51)] },
  ]);
  expect(await listTurnovers(1, date)).toMatchObject([
    { id: 1, scheduled: true, checkOutTime: "10:15", occupancy: "checkout-pending", nextArrival: { date, time: "13:00", channel: "airbnb", nights: 4 } },
    { id: 2, scheduled: false, occupancy: "arrival-pending", nextArrival: { date, channel: "booking", nights: 1 } },
    { id: 3, scheduled: true, occupancy: "checkout-pending", nextArrival: { date: "2026-12-02", channel: "booking", nights: 5 } },
    { id: 4, scheduled: false, occupancy: "staying", nextArrival: null },
    { id: 5, scheduled: false, occupancy: "staying", nextArrival: null },
  ]);
});

it("uses imported stay schedules by property, platform and stable iCal identity", async () => {
  findMany.mockResolvedValue([{ id: 9, name: "E", checkInTime: "14:00", checkOutTime: "11:00", reservations: [],
    cleaningTurnovers: [], cleaningWorkAssignments: [], dateOverrides: [],
    calendarEvents: [
      { startDate: "2026-11-28", endDate: date, platform: "airbnb", summary: "Reserved", uid: "old" },
      { startDate: date, endDate: "2026-12-01", platform: "airbnb", summary: "Reserved", uid: "new" },
    ],
    calendarStaySchedules: [
      { platform: "airbnb", uid: "old", departure: "12:00" },
      { platform: "airbnb", uid: "new", arrival: "13:30", arrivalAsap: true },
    ],
  }]);
  expect(await listTurnovers(1, date)).toMatchObject([
    { id: 9, scheduled: true, checkOutTime: "12:00", nextArrival: { time: "13:30", channel: "airbnb", arrivalAsap: true } },
  ]);
});

it("keeps the expected hours and waits for manual checkout confirmation", async () => {
  const fixtures = ["11:00", "12:00"].map((time, index) => ({
    id: index + 1, name: "QA " + index, checkInTime: "14:00", checkOutTime: "11:00",
    calendarEvents: [], calendarStaySchedules: [], cleaningTurnovers: [], cleaningWorkAssignments: [], dateOverrides: [],
    reservations: [reservation(20 + index, "2026-11-28", date, "direct", null, index ? { expectedCheckOutTime: time } : {})],
  }));
  findMany.mockResolvedValue(fixtures);
  expect(await listTurnovers(1, date)).toMatchObject([
    { checkOutTime: "11:00", checkoutAt: null, occupancy: "checkout-pending" },
    { checkOutTime: "12:00", checkoutAt: null, occupancy: "checkout-pending" },
  ]);
});

it("includes recorded guest names only when requested and keeps anonymous iCal stays identifiable by channel", async () => {
  const base = { checkInTime: "14:00", checkOutTime: "11:00", calendarStaySchedules: [], cleaningTurnovers: [],
    cleaningWorkAssignments: [], dateOverrides: [] };
  findMany.mockResolvedValue([
    { ...base, id: 1, name: "QA", calendarEvents: [], reservations: [
      { ...reservation(12, "2026-11-29", date, "booking"), name: "Salida de prueba" },
      { ...reservation(13, date, "2026-12-02", "vrbo"), name: "Ingreso de prueba" },
    ] },
    { ...base, id: 2, name: "QA iCal", reservations: [],
      calendarEvents: [{ startDate: "2026-11-28", endDate: date, platform: "airbnb", summary: "Reserved", uid: "test-ical" }] },
  ]);
  const privileged = await listTurnovers(1, date, 1, { includeGuests: true });
  expect(privileged).toMatchObject([
    { departure: { channel: "booking", guestName: "Salida de prueba", reservationId: 12 },
      nextArrival: { channel: "vrbo", guestName: "Ingreso de prueba", reservationId: 13 } },
    { departure: { channel: "airbnb", guestName: null, reservationId: null } },
  ]);
  const limited = await listTurnovers(1, date);
  expect(limited[0].departure).toEqual({ channel: "booking" });
  expect(limited[0].nextArrival).not.toHaveProperty("guestName");
  expect(limited[0].nextArrival).not.toHaveProperty("reservationId");
});
