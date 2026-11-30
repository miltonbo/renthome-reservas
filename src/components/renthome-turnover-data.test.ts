import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { arrivalLabel, arrivalOnDate, CleaningPriority, cleaningWindow, formatTurnoverCopy, sortCleanings, type Turnover } from "./renthome-turnover-data";

const date = "2026-11-30";
const base: Turnover = { id: 1, name: "QA", scheduled: true, checkOutTime: "11:00",
  nextArrival: null, occupancy: "checkout-pending", checkoutAt: null, readyAt: null, cleaner: null };
const room = (id: number, time: string | null, released: boolean, channel = "direct"): Turnover => ({
  ...base, id, name: "QA " + id, checkoutAt: released ? "2026-11-30T15:00:00Z" : null,
  nextArrival: time ? { date, time, channel, nights: 1 } : null,
});

it("copies selected-date cleaning status and arrival details, excluding arrivals without a cleaning", () => {
  const rows = [
    room(1, "13:00", false, "airbnb"),
    { ...room(2, "14:00", false), scheduled: false },
    { ...room(3, null, true), readyAt: "2026-11-30T16:00:00Z", cleaner: { id: 1, name: "Ana Prueba" } },
  ];
  expect(formatTurnoverCopy(date, rows)).toBe([
    "*LIMPIEZAS 30/11*",
    "1. *QA 1*: Salida prevista 11:00 · Ingreso 13:00 · Airbnb · 1 noche",
    "2. *QA 3*: Limpio y listo · Sin ingreso ese día · Realizada por Ana Prueba",
  ].join("\n\n"));
});

it("orders actionable rooms first, earlier arrivals next, then Airbnb as a tie breaker", () => {
  const rows = [room(1, "14:00", true, "airbnb"), room(2, "12:00", false), room(3, "13:00", true),
    room(4, null, true), room(5, "14:00", true), room(6, null, false)];
  expect(rows.sort((a, b) => sortCleanings(a, b, date)).map((item) => item.id)).toEqual([3, 1, 5, 4, 2, 6]);
  expect(cleaningWindow({ ...room(7, "13:45", false), checkOutTime: "11:30" }, date)).toBe("Ventana prevista: 2 h 15 min");
});

it("puts flexible early arrivals first among same-day arrivals without bypassing checkout", () => {
  const early = (item: Turnover, day = date): Turnover => ({
    ...item, nextArrival: { ...item.nextArrival!, date: day, arrivalAsap: true },
  });
  const todayEarly = early(room(2, "16:00", true, "booking"));
  const tomorrowEarly = early(room(3, "16:00", true), "2026-12-01");
  const unconfirmed = early(room(4, "14:00", false));
  const rows = [room(1, "09:00", true, "airbnb"), todayEarly, tomorrowEarly, unconfirmed, { ...room(5, null, true), checkOutTime: "10:00" }];
  expect(rows.sort((a, b) => sortCleanings(a, b, date)).map((item) => item.id)).toEqual([2, 1, 5, 3, 4]);
  expect(arrivalLabel(todayEarly.nextArrival!, date)).toBe("Lo más antes posible · Booking.com · 1 noche");
  expect(cleaningWindow(todayEarly, date)).toBeNull();
});

it("shows urgency only for arrivals on the cleaning date", () => {
  const airbnb = room(1, "14:00", true, "airbnb");
  const later: Turnover = { ...airbnb, nextArrival: { ...airbnb.nextArrival!, date: "2026-12-23", arrivalAsap: true } };
  expect(renderToStaticMarkup(CleaningPriority({ room: airbnb, date }))).toContain("Prioridad Airbnb");
  const badge = renderToStaticMarkup(CleaningPriority({ room: later, date }));
  expect(badge).toContain("Sin ingreso ese día");
  expect(badge).not.toContain("Prioridad");
  const copied = formatTurnoverCopy(date, [later]);
  expect(copied).toContain("Sin ingreso ese día");
  expect(copied).not.toMatch(/23\/12|Airbnb/);
  expect(arrivalOnDate(later, "2026-12-23")).toEqual(later.nextArrival);
});
