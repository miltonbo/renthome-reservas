import { prisma } from "@/lib/prisma";
import { ownerLodgingPaidInBobMinor } from "@/lib/owner-report-lodging";
import { monthOffset, ownerOccupancy, reportDate } from "@/lib/owner-report";

export async function loadOwnerOccupancy(propertyId: number, from: string, toExclusive: string, exchangeRate: number, today: string) {
  const month = `${from.slice(0, 7)}-01`;
  const firstMonth = monthOffset(month, -12);
  const occupancyEnd = toExclusive < today ? toExclusive : today;
  const fromDate = new Date(`${firstMonth}T00:00:00Z`);
  const endDate = new Date(`${occupancyEnd}T00:00:00Z`);
  const [reservations, events, blocks, earliest] = await Promise.all([
    prisma.reservation.findMany({
      where: { propertyId, status: "confirmed", checkIn: { lt: endDate }, checkOut: { gt: fromDate } },
      select: {
        checkIn: true, checkOut: true, priceCurrency: true, totalPrice: true, nightlyPrice: true,
        guaranteeAmount: true, settledManuallyAt: true,
        moneyMovements: { select: { id: true, type: true, amountMinor: true, currency: true, occurredAt: true } },
        ownerReportRate: { select: { nightlyMinor: true, currency: true } },
      },
    }),
    prisma.calendarEvent.findMany({
      where: { propertyId, startDate: { lt: occupancyEnd }, endDate: { gt: firstMonth }, platform: { not: "booking" } },
      select: { startDate: true, endDate: true, platform: true, summary: true },
    }),
    prisma.dateOverride.findMany({ where: { propertyId, type: "closed", date: { gte: firstMonth, lt: occupancyEnd } }, select: { date: true } }),
    prisma.reservation.findFirst({
      where: { propertyId, status: "confirmed", checkIn: { lt: endDate } },
      orderBy: { checkIn: "asc" }, select: { checkIn: true },
    }),
  ]);
  const source = {
    rentals: reservations.map((reservation) => {
      const paidBobMinor = ownerLodgingPaidInBobMinor(reservation);
      return {
        checkIn: reportDate(reservation.checkIn), checkOut: reportDate(reservation.checkOut),
        priceCurrency: paidBobMinor == null ? reservation.priceCurrency : "BOB",
        totalPrice: paidBobMinor == null ? reservation.totalPrice : paidBobMinor / 100,
        nightlyPrice: reservation.nightlyPrice, ownerReportRate: reservation.ownerReportRate,
      };
    }),
    events, blocks,
  };
  const dates = [
    ...(earliest ? [reportDate(earliest.checkIn)] : []),
    ...events.map(({ startDate }) => startDate),
    ...blocks.map(({ date }) => date),
  ];
  const firstRecorded = dates.reduce((first, date) => date < first ? date : first, occupancyEnd);
  const occupancyStart = firstRecorded > from ? firstRecorded : from;
  const historyStart = `${firstRecorded.slice(0, 7)}-01`;
  const history = [];
  for (let cursor = firstMonth < historyStart ? historyStart : firstMonth; cursor < month && cursor < occupancyEnd;) {
    const next = monthOffset(cursor, 1);
    if (next > occupancyEnd) break;
    history.push({ month: cursor, stats: ownerOccupancy(source, cursor < firstRecorded ? firstRecorded : cursor, next, exchangeRate) });
    cursor = next;
  }
  return { occupancy: ownerOccupancy(source, occupancyStart, occupancyEnd, exchangeRate), occupancyStart, occupancyEnd, history };
}
