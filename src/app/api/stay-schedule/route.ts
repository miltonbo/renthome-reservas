import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canManageProperty } from "@/lib/ownership";
import { isAdvisoryBookingEvent, isAvailabilityBlockEvent } from "@/lib/calendar-event-kind";

type StayRef = { propertyId: number; reservationId: number } | { propertyId: number; platform: string; uid: string };
const validTime = (value: unknown): value is string | null => value === null ||
  typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const validId = (value: number) => Number.isSafeInteger(value) && value > 0;

function stayRef(request: Request): StayRef | null {
  const input = new URL(request.url).searchParams;
  const propertyId = Number(input.get("propertyId"));
  if (!validId(propertyId)) return null;
  if (input.has("reservationId")) {
    const reservationId = Number(input.get("reservationId"));
    return validId(reservationId) ? { propertyId, reservationId } : null;
  }
  const platform = input.get("platform")?.trim().toLowerCase() ?? "";
  const uid = input.get("uid") ?? "";
  return /^[a-z0-9-]{1,50}$/.test(platform) && uid.length > 0 && uid.length <= 1024
    ? { propertyId, platform, uid } : null;
}

async function loadStay(ref: StayRef) {
  const defaultsSelect = { select: { checkInTime: true, checkOutTime: true } } as const;
  if ("reservationId" in ref) {
    const reservation = await prisma.reservation.findFirst({
      where: { id: ref.reservationId, propertyId: ref.propertyId, status: "confirmed" },
      select: { expectedCheckInTime: true, expectedCheckOutTime: true, arrivalAsap: true, linkedEventPlatform: true, linkedEventUid: true,
        linkedEventRole: true, extensionOfId: true, platform: true, property: defaultsSelect },
    });
    if (!reservation) return null;
    const canPrioritizeArrival = !reservation.extensionOfId && reservation.linkedEventRole !== "extension";
    const linked = reservation.linkedEventUid && canPrioritizeArrival
      ? { propertyId: ref.propertyId, platform: (reservation.linkedEventPlatform || reservation.platform).toLowerCase(), uid: reservation.linkedEventUid }
      : null;
    const synced = linked ? await prisma.calendarStaySchedule.findUnique({
      where: { propertyId_platform_uid: linked }, select: { arrival: true, departure: true, arrivalAsap: true },
    }) : null;
    return {
      arrival: reservation.expectedCheckInTime ?? synced?.arrival ?? null,
      departure: reservation.expectedCheckOutTime ?? synced?.departure ?? null,
      arrivalAsap: canPrioritizeArrival && (synced?.arrivalAsap ?? reservation.arrivalAsap ?? false),
      canPrioritizeArrival,
      defaultArrival: reservation.property.checkInTime,
      defaultDeparture: reservation.property.checkOutTime,
      linked,
    };
  }
  const event = await prisma.calendarEvent.findFirst({
    where: { propertyId: ref.propertyId, platform: ref.platform, uid: ref.uid },
    select: { platform: true, summary: true, property: defaultsSelect },
  });
  if (!event || isAdvisoryBookingEvent(event) || isAvailabilityBlockEvent(event)) return null;
  const synced = await prisma.calendarStaySchedule.findUnique({
    where: { propertyId_platform_uid: ref }, select: { arrival: true, departure: true, arrivalAsap: true },
  });
  const linkedReservation = synced?.arrivalAsap == null ? await prisma.reservation.findFirst({
    where: { propertyId: ref.propertyId, status: "confirmed", linkedEventUid: ref.uid, extensionOfId: null,
      AND: [
        { OR: [{ linkedEventPlatform: ref.platform }, { linkedEventPlatform: null, platform: ref.platform }] },
        { OR: [{ linkedEventRole: null }, { linkedEventRole: { not: "extension" } }] },
      ] },
    select: { arrivalAsap: true }, orderBy: { id: "asc" },
  }) : null;
  return { arrival: synced?.arrival ?? null, departure: synced?.departure ?? null,
    arrivalAsap: synced?.arrivalAsap ?? linkedReservation?.arrivalAsap ?? false, canPrioritizeArrival: true,
    defaultArrival: event.property.checkInTime, defaultDeparture: event.property.checkOutTime, linked: null };
}

async function authorizedStay(request: Request) {
  const session = await getSession();
  if (!session) return { error: Response.json({ error: "Inicia sesión para editar horarios." }, { status: 401 }) };
  const ref = stayRef(request);
  if (!ref) return { error: Response.json({ error: "La estadía no es válida." }, { status: 400 }) };
  if (!await canManageProperty(ref.propertyId, session.userId, session.role)) {
    return { error: Response.json({ error: "No se encontró la estadía." }, { status: 404 }) };
  }
  const stay = await loadStay(ref);
  if (!stay) return { error: Response.json({ error: "La estadía ya no está disponible." }, { status: 404 }) };
  return { ref, stay };
}

export async function GET(request: Request) {
  const result = await authorizedStay(request);
  if (result.error) return result.error;
  const { arrival, departure, arrivalAsap, canPrioritizeArrival, defaultArrival, defaultDeparture } = result.stay;
  return Response.json({ arrival, departure, arrivalAsap, canPrioritizeArrival, defaultArrival, defaultDeparture },
    { headers: { "Cache-Control": "private, no-store" } });
}

export async function PATCH(request: Request) {
  const result = await authorizedStay(request);
  if (result.error) return result.error;
  const body = await request.json().catch(() => null);
  if (!validTime(body?.arrival) || !validTime(body?.departure)) {
    return Response.json({ error: "Usa un horario válido en formato de 24 horas." }, { status: 400 });
  }
  const { ref, stay } = result;
  if (body.arrivalAsap !== undefined && typeof body.arrivalAsap !== "boolean") {
    return Response.json({ error: "La prioridad de ingreso no es válida." }, { status: 400 });
  }
  const { arrival, departure } = body as { arrival: string | null; departure: string | null };
  const arrivalAsap = stay.canPrioritizeArrival && (body.arrivalAsap ?? stay.arrivalAsap);
  const times = { arrival, departure, arrivalAsap };
  const imported = "reservationId" in ref ? stay.linked : ref;
  if ("reservationId" in ref) {
    const saved = await prisma.$transaction(async (db) => {
      const change = await db.reservation.updateMany({
        where: { id: ref.reservationId, propertyId: ref.propertyId, status: "confirmed" },
        data: { expectedCheckInTime: arrival, expectedCheckOutTime: departure, arrivalAsap },
      });
      if (!change.count) return false;
      if (imported) await db.calendarStaySchedule.upsert({
        where: { propertyId_platform_uid: imported }, create: { ...imported, ...times }, update: times,
      });
      return true;
    });
    if (!saved) return Response.json({ error: "La estadía cambió. Actualiza el calendario." }, { status: 409 });
  } else {
    await prisma.calendarStaySchedule.upsert({
      where: { propertyId_platform_uid: ref }, create: { ...ref, ...times }, update: times,
    });
  }
  return Response.json({ ...times, canPrioritizeArrival: stay.canPrioritizeArrival,
    defaultArrival: stay.defaultArrival, defaultDeparture: stay.defaultDeparture });
}
