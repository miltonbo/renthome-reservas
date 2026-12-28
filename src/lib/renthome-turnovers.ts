import { prisma } from "@/lib/prisma";
import { isAdvisoryBookingEvent, isAvailabilityBlockEvent } from "@/lib/calendar-event-kind";
import { ownerUsePeriods } from "@/lib/date-overrides";
import { reservationNights } from "@/lib/reservation-dates";
import type { CheckoutStay } from "@/lib/renthome-turnover-checkout";

type Stay = { start: string; end: string; platform: string; extension: boolean; root?: number; bookingId?: number; link?: string;
  arrival?: string | null; departure?: string | null; arrivalAsap?: boolean; guestName?: string };

export async function listTurnovers(ownerId: number, date: string, administratorId?: number, options: {
  includeGuests?: boolean; propertyId?: number; propertyIds?: number[]; checkoutStay?: CheckoutStay;
} = {}) {
  const day = new Date(date + "T00:00:00Z");
  const properties = await prisma.property.findMany({
    where: {
      userId: ownerId, isPaused: false, financialModel: { not: "parking" },
      id: options.propertyId ?? (options.propertyIds && { in: options.propertyIds }),
      ...(administratorId !== undefined && {
        OR: [{ userId: administratorId }, { managers: { some: { managerId: administratorId } } }],
      }),
    },
    select: {
      id: true, name: true, checkInTime: true, checkOutTime: true, cleaningEnabled: true,
      reservations: {
        where: { status: "confirmed", checkOut: { gte: day } },
        select: { id: true, platform: true, checkIn: true, checkOut: true, expectedCheckInTime: true, expectedCheckOutTime: true, arrivalAsap: true, extensionOfId: true, linkedEventUid: true,
          linkedEventPlatform: true, linkedEventRole: true,
          ...(options.includeGuests && { name: true, extensionOf: { select: { name: true } } }) },
      },
      calendarEvents: {
        where: { endDate: { gte: date } },
        select: { startDate: true, endDate: true, platform: true, summary: true, uid: true },
      },
      calendarStaySchedules: { select: { platform: true, uid: true, arrival: true, departure: true, arrivalAsap: true } },
      cleaningTurnovers: { where: { date }, select: { checkoutAt: true, readyAt: true } },
      cleaningTurnoverPriorities: { where: { date }, select: { priority: true } },
      cleaningWorkAssignments: { where: { date }, select: { cleaner: { select: { id: true, name: true } } } },
      dateOverrides: {
        where: { OR: [{ type: "closed" }, { type: "cleaning", date }] },
        select: { propertyId: true, date: true, type: true, note: true },
      },
    },
    orderBy: { name: "asc" },
  });
  return properties.flatMap((property) => {
    const times = new Map(property.calendarStaySchedules.map((item) => [item.platform + ":" + item.uid, item]));
    const manual: Stay[] = property.reservations.map((stay) => {
      const link = stay.linkedEventUid ? (stay.linkedEventPlatform || stay.platform).toLowerCase() + ":" + stay.linkedEventUid : undefined;
      const extension = stay.extensionOfId !== null || stay.linkedEventRole === "extension";
      const linkedTime = link && !extension ? times.get(link) : undefined;
      return {
        start: stay.checkIn.toISOString().slice(0, 10), end: stay.checkOut.toISOString().slice(0, 10),
        platform: stay.platform, bookingId: stay.id, root: stay.extensionOfId ?? undefined, link, extension,
        arrival: stay.expectedCheckInTime ?? linkedTime?.arrival, departure: stay.expectedCheckOutTime ?? linkedTime?.departure,
        arrivalAsap: !extension && (linkedTime?.arrivalAsap ?? stay.arrivalAsap ?? false),
        guestName: stay.name?.trim() || stay.extensionOf?.name.trim() || undefined,
      };
    });
    const priorityLinks = new Set(manual.filter((stay) => stay.arrivalAsap).map((stay) => stay.link));
    const synced: Stay[] = property.calendarEvents
      .filter((event) => !isAdvisoryBookingEvent(event) && !isAvailabilityBlockEvent(event))
      .map((event) => {
        const link = event.platform.toLowerCase() + ":" + event.uid;
        const schedule = times.get(link);
        return {
          start: event.startDate, end: event.endDate, platform: event.platform, link,
          arrival: schedule?.arrival,
          departure: schedule?.departure,
          arrivalAsap: schedule?.arrivalAsap ?? priorityLinks.has(link),
          extension: property.reservations.some((stay) =>
            stay.linkedEventRole === "extension" && stay.linkedEventUid === event.uid
            && stay.linkedEventPlatform?.toLowerCase() === event.platform.toLowerCase()
            && stay.checkOut.toISOString().slice(0, 10) === event.startDate),
        };
      });
    const stays = [...manual, ...synced];
    const ownerPeriods = ownerUsePeriods(property.dateOverrides);
    const duringOwnerUse = ownerPeriods.some(({ startDate, endDate }) => startDate <= date && date < endDate);
    const ongoing = stays.some((stay) => (stay.start < date || stay.extension && stay.start === date) && stay.end > date);
    const outgoing = stays.filter((stay) => stay.start < date && stay.end === date);
    const guestCheckout = !ongoing && outgoing.length > 0;
    const departure = guestCheckout ? outgoing.slice().sort((a, b) =>
      Number(Boolean(b.bookingId)) - Number(Boolean(a.bookingId)) || b.start.localeCompare(a.start))[0] : null;
    const checkoutStay = options.checkoutStay;
    const departureMatches = checkoutStay && guestCheckout && outgoing.some((stay) =>
      "reservationId" in checkoutStay ? stay.bookingId === checkoutStay.reservationId
        : !stay.bookingId && stay.link === checkoutStay.platform + ":" + checkoutStay.uid);
    const scheduled = property.cleaningEnabled !== false && (property.dateOverrides.some((override) => override.type === "cleaning")
      || ownerPeriods.some(({ endDate }) => endDate === date)
      || (!duringOwnerUse && guestCheckout));
    const turnover = property.cleaningTurnovers[0];
    const next = stays.filter((stay) => stay.start >= date && stay.end > stay.start && !stay.extension)
      .sort((a, b) => a.start.localeCompare(b.start) || b.end.localeCompare(a.end))[0];
    const occupancy = guestCheckout && !turnover?.checkoutAt && !turnover?.readyAt ? "checkout-pending" : ongoing ? "staying"
      : duringOwnerUse ? "owner-use" : next?.start === date ? "arrival-pending" : "no-stay";
    if (!scheduled && !turnover && occupancy === "no-stay") return [];
    const related = next ? stays.filter((stay) => stay === next
      || (next.link && stay.link === next.link)
      || (next.bookingId !== undefined && stay.root === next.bookingId)) : [];
    let arrivalEnd = next?.end ?? "";
    if (next) {
      for (const stay of related.sort((a, b) => a.start.localeCompare(b.start))) {
        if (stay.start <= arrivalEnd && stay.end > arrivalEnd) arrivalEnd = stay.end;
      }
    }
    const checkOutTime = outgoing.map((stay) => stay.departure).filter((time): time is string => !!time).sort().at(-1) ?? property.checkOutTime;
    function guestDetails(stay: Stay) {
      const named = stay.bookingId ? stay : manual.find((record) => stay.link && stay.link === record.link && record.start === stay.start);
      return options.includeGuests ? { guestName: named?.guestName ?? null, reservationId: named?.bookingId ?? null } : {};
    }
    return [{
      id: property.id, name: property.name, scheduled,
      checkOutTime,
      occupancy,
      departure: departure ? { channel: departure.platform.toLowerCase(), ...guestDetails(departure) } : null,
      ...(checkoutStay && { departureMatches: Boolean(departureMatches) }),
      nextArrival: next ? { date: next.start, time: next.arrival ?? property.checkInTime, arrivalAsap: next.arrivalAsap ?? false,
        channel: next.platform.toLowerCase(), nights: reservationNights(next.start, arrivalEnd), ...guestDetails(next) } : null,
      checkoutAt: turnover?.checkoutAt ?? null,
      readyAt: turnover?.readyAt ?? null,
      priority: property.cleaningTurnoverPriorities?.[0]?.priority ?? 0,
      cleaner: property.cleaningWorkAssignments[0]?.cleaner ?? null,
    }];
  });
}
