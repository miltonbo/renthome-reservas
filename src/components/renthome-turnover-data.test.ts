import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { arrivalOnDate, CleaningPriority, formatTurnoverCopy, sortCleaningAgenda, sortCleanings, type ManualCleaning, type Turnover } from "./renthome-turnover-data";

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
    "1. *QA 1*: Salida por confirmar · Ingreso el mismo día · Airbnb · Prioridad 1",
    "2. *QA 3*: Limpio y listo · Sin ingreso ese día · Realizada por Ana Prueba",
  ].join("\n\n"));
});

it("orders released rooms first at the same priority, independently of scheduled hours and channel", () => {
  const rows = [room(1, "14:00", true, "airbnb"), room(2, "12:00", false), room(3, "13:00", true),
    room(4, null, true), room(5, "14:00", true), room(6, null, false)];
  expect(rows.sort(sortCleanings).map((item) => item.id)).toEqual([1, 3, 4, 5, 2, 6]);
});

it("combines both cleaning types in priority order without authorizing an unreleased turnover", () => {
  const urgent = { ...room(2, null, false), priority: 1 };
  const manual: ManualCleaning = { id: "scheduled", propertyId: 3, property: { name: "Manual QA" }, date, time: "10:30",
    updatedAt: date, completedAt: null, cleaner: null, priority: -1 };
  expect(sortCleaningAgenda([room(1, "08:00", true), urgent], [manual])).toEqual([
    { turnover: urgent }, { turnover: room(1, "08:00", true) }, { manual },
  ]);
  const copied = formatTurnoverCopy(date, [room(1, "08:00", true), urgent], [manual]);
  expect(copied).toContain("1. *QA 2*: Salida por confirmar · Sin ingreso ese día · Prioridad 1");
  expect(copied).toContain("3. *Manual QA*: Prioridad 3 · Durante la estadía · Hora programada 10:30");
  expect(copied).not.toMatch(/08:00|11:00/);
  const reordered = ["manual:scheduled", "turnover:2", "turnover:1"];
  expect(sortCleaningAgenda([room(1, "08:00", true), urgent], [manual], reordered)[0]).toEqual({ manual });
  expect(formatTurnoverCopy(date, [room(1, "08:00", true), urgent], [manual], reordered)).toContain("1. *Manual QA*: Prioridad 1");
});

it("shows the priority set by administration and only lists arrival information for the same day", () => {
  const airbnb = room(1, "14:00", true, "airbnb");
  const later: Turnover = { ...airbnb, nextArrival: { ...airbnb.nextArrival!, date: "2026-12-23", arrivalAsap: true } };
  const first = renderToStaticMarkup(CleaningPriority({ position: 1, total: 3 }));
  const last = renderToStaticMarkup(CleaningPriority({ position: 3, total: 3 }));
  expect(first).toContain("Prioridad 1");
  expect(first).toContain("#e11d48 100%");
  expect(last).toContain("Prioridad 3");
  expect(last).toContain("#e11d48 0%");
  const copied = formatTurnoverCopy(date, [later]);
  expect(copied).toContain("Sin ingreso ese día");
  expect(copied).not.toMatch(/23\/12|Airbnb/);
  expect(arrivalOnDate(later, "2026-12-23")).toEqual(later.nextArrival);
});
