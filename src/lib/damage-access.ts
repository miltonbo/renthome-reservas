import { prisma } from "@/lib/prisma";
import { getRentHomeCleaningContext } from "@/lib/renthome-cleaning-access";
import { isAvailabilityBlockSummary } from "@/lib/calendar-event-kind";
import { parseReservationDate } from "@/lib/reservation-dates";
import { parkingStayGuestName } from "@/lib/parking-stay";

export type DamageContext = NonNullable<Awaited<ReturnType<typeof getRentHomeCleaningContext>>>;
export function damageProperties(ctx: DamageContext) {
  return {
    userId: ctx.ownerId,
    financialModel: { not: "parking" },
    ...(!ctx.supervisor && ctx.user.userId !== ctx.ownerId && { managers: { some: { managerId: ctx.user.userId } } }),
  };
}

export function damageReports(ctx: DamageContext) {
  return {
    deletedAt: null,
    property: damageProperties(ctx),
    ...(ctx.supervisor && { authorId: ctx.user.userId }),
  };
}

export async function findDamageStay(propertyId: number, date: string) {
  const day = parseReservationDate(date)!;
  const base = { propertyId, status: "confirmed" };
  const select = { id: true, name: true, platform: true } as const;
  const checkout = await prisma.reservation.findFirst({
    where: { ...base, checkOut: day }, select, orderBy: [{ checkIn: "desc" }, { id: "desc" }],
  });
  if (checkout) return { reservationId: checkout.id, calendarEventId: null, guestName: parkingStayGuestName(checkout.name, checkout.platform), channel: checkout.platform };
  const [current, imported] = await Promise.all([
    prisma.reservation.findFirst({
      where: { ...base, checkIn: { lte: day }, checkOut: { gt: day } },
      select, orderBy: [{ checkIn: "desc" }, { id: "desc" }],
    }),
    prisma.calendarEvent.findMany({
      where: { propertyId, platform: { not: "booking" }, startDate: { lte: date }, endDate: { gte: date } },
      select: { id: true, summary: true, platform: true, endDate: true },
      orderBy: [{ endDate: "asc" }, { startDate: "desc" }, { id: "desc" }],
    }),
  ]);
  const event = imported.find((candidate) => !isAvailabilityBlockSummary(candidate.summary));
  if (current && event?.endDate !== date) return { reservationId: current.id, calendarEventId: null, guestName: parkingStayGuestName(current.name, current.platform), channel: current.platform };
  if (event) {
    const name = parkingStayGuestName(event.summary, event.platform);
    return { reservationId: null, calendarEventId: event.id, guestName: /^(reserved|reservado|reservada)$/i.test(name) ? null : name || null, channel: event.platform };
  }
  return { reservationId: null, calendarEventId: null, guestName: null, channel: null };
}
