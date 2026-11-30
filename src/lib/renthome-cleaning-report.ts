import { prisma } from "@/lib/prisma";
import { parseReservationDate } from "@/lib/reservation-dates";

export type CleaningReportPeriod = "week" | "month";

export function cleaningReportRange(anchor: string, period: CleaningReportPeriod) {
  const start = parseReservationDate(anchor);
  if (!start) throw new Error("Invalid report date");
  if (period === "week") start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
  else start.setUTCDate(1);
  const end = new Date(start);
  if (period === "week") end.setUTCDate(end.getUTCDate() + 7);
  else end.setUTCMonth(end.getUTCMonth() + 1);
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

export async function loadCleaningReport(ownerId: number, anchor: string, period: CleaningReportPeriod) {
  const range = cleaningReportRange(anchor, period);
  const completedInPeriod = { gte: new Date(range.start + "T00:00:00-04:00"), lt: new Date(range.end + "T00:00:00-04:00") };
  const [records, manual] = await Promise.all([prisma.cleaningRecord.findMany({
    where: {
      property: { userId: ownerId }, status: "done",
      doneAt: completedInPeriod,
    },
    orderBy: [{ doneAt: "desc" }, { propertyId: "asc" }],
    select: { propertyId: true, date: true, doneAt: true, property: { select: { name: true } } },
  }), prisma.rentHomeManualCleaning.findMany({
    where: { property: { userId: ownerId }, cancelledAt: null, completedAt: completedInPeriod },
    select: { id: true, propertyId: true, date: true, completedAt: true,
      property: { select: { name: true } }, cleaner: { select: { id: true, name: true } } },
  })]);
  const dates = [...new Set(records.map((record) => record.date))];
  const assignments = dates.length ? await prisma.cleaningWorkAssignment.findMany({
    where: { property: { userId: ownerId }, date: { in: dates } },
    select: { propertyId: true, date: true, cleaner: { select: { id: true, name: true } } },
  }) : [];
  const byCleaning = new Map(assignments.map(({ propertyId, date, cleaner }) => [propertyId + "|" + date, cleaner]));
  const people = new Map<number, { name: string; cleanings: number; properties: Set<number> }>();
  let unassigned = 0;
  const detail = [
    ...records.map((record) => ({ key: record.propertyId + "|" + record.date, manual: false, propertyId: record.propertyId,
      plannedDate: record.date, property: record.property.name, completedAt: record.doneAt,
      cleaner: byCleaning.get(record.propertyId + "|" + record.date) ?? null })),
    ...manual.map((record) => ({ key: record.id, manual: true, propertyId: record.propertyId,
      plannedDate: record.date, property: record.property.name, completedAt: record.completedAt, cleaner: record.cleaner })),
  ].sort((a, b) => (b.completedAt?.getTime() ?? 0) - (a.completedAt?.getTime() ?? 0) || a.propertyId - b.propertyId);
  for (const { cleaner, propertyId } of detail) {
    if (cleaner) {
      const person = people.get(cleaner.id) ?? { name: cleaner.name, cleanings: 0, properties: new Set<number>() };
      person.cleanings++;
      person.properties.add(propertyId);
      people.set(cleaner.id, person);
    } else unassigned++;
  }
  return { ...range, total: detail.length, unassigned, properties: new Set(detail.map(({ propertyId }) => propertyId)).size,
    people: [...people.entries()].map(([id, person]) => ({ id, name: person.name,
      cleanings: person.cleanings, properties: person.properties.size }))
      .sort((a, b) => b.cleanings - a.cleanings || a.name.localeCompare(b.name, "es")),
    detail };
}
