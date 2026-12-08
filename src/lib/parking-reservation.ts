import { canManageProperty } from "@/lib/ownership";
import { prisma } from "@/lib/prisma";
import { sameRentHomeBuilding } from "@/lib/renthome-buildings";
import { isAvailabilityBlockSummary } from "@/lib/calendar-event-kind";
import { parkingStayGuestName } from "@/lib/parking-stay";
import { parseReservationDate } from "@/lib/reservation-dates";

export async function loadParkingAccommodation(
  source: { reservationId?: number | null; calendarEventId?: number | null },
  parking: { name: string; userId: number },
  session: { userId: number; role: string },
) {
  const id = source.reservationId ?? source.calendarEventId;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return null;
  const property = { userId: parking.userId, financialModel: { not: "parking" } };
  const propertySelect = { select: { id: true, name: true } };
  const stay = source.reservationId != null
    ? await prisma.reservation.findFirst({
      where: { id, status: "confirmed", property },
      select: { name: true, platform: true, checkIn: true, checkOut: true, property: propertySelect },
    })
    : await prisma.calendarEvent.findFirst({
      where: { id, platform: "airbnb", property },
      select: { summary: true, platform: true, startDate: true, endDate: true, property: propertySelect },
    });
  if (!stay || !sameRentHomeBuilding(parking.name, stay.property.name) ||
    !(await canManageProperty(stay.property.id, session.userId, session.role))) return null;
  if ("name" in stay) return { ...stay, name: parkingStayGuestName(stay.name, stay.platform) };
  if (isAvailabilityBlockSummary(stay.summary)) return null;
  const checkIn = parseReservationDate(stay.startDate);
  const checkOut = parseReservationDate(stay.endDate);
  if (!checkIn || !checkOut || checkOut <= checkIn) return null;
  return { name: parkingStayGuestName(stay.summary, stay.platform), checkIn, checkOut };
}
