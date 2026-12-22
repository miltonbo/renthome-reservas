import { randomBytes } from "node:crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { notifyRentHome, pushConfig } from "@/lib/renthome-push";
import { prisma } from "@/lib/prisma";
import { rentHomeAvailability, rentHomeCatalog, rentHomeDates } from "@/lib/renthome";
import { checkRateLimit } from "@/lib/rate-limit";
import { boliviaDateString } from "@/lib/messaging-availability";
import { quoteRentHomeGroup, rentHomeGroups, rentHomeStayForGuests } from "@/lib/renthome-group";
import { rentHomeLandmarkDistances, rentHomePublicMapLocation } from "@/lib/renthome-building-locations";
import { rentHomeWhatsApp } from "@/lib/renthome-public";

class RequestConflict extends Error {
  constructor(readonly code: "duplicate_request" | "active_request" | "availability_changed", message: string) {
    super(message);
  }
}

function normalizePhone(value: unknown) {
  if (typeof value !== "string") return null;
  const clean = value.replace(/[\s().-]/g, "");
  if (!/^\+?\d{8,17}$/.test(clean)) return null;
  const digits = clean.replace(/^(?:\+|00)/, "");
  const international = /^\d{8}$/.test(clean) && !clean.startsWith("00") ? `591${digits}` : digits;
  return /^[1-9]\d{7,14}$/.test(international) ? `+${international}` : null;
}

function phoneVariants(phone: string) {
  const digits = phone.slice(1);
  const local = /^591\d{8}$/.test(digits) ? digits.slice(3) : null;
  return [phone, digits, `00${digits}`, ...(local ? [local] : [])];
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  let query;
  try {
    if (params.has("checkIn") || params.has("checkOut")) {
      query = rentHomeDates({ checkIn: params.get("checkIn"), checkOut: params.get("checkOut"), guests: params.get("guests") });
    }
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 400 });
  }
  const guests = query?.guests ?? 0;
  const options = await rentHomeCatalog(query, guests >= 3);
  const alternatives = rentHomeGroups(options, guests);
  const allGroups = params.get("groups") === "all";
  const groups = (allGroups ? alternatives : alternatives.slice(0, 3)).map((group) => ({
    ...group, distanceMeters: group.distanceMeters > 0 ? Math.max(10, Math.round(group.distanceMeters / 10) * 10) : 0,
  }));
  const listings = (allGroups ? [] : options.filter((item) => item.details.capacity >= guests)).map(({ building, totalMinor, savingsMinor, launchSavingsMinor, ...listing }) => {
    const quote = totalMinor == null ? { totalMinor, savingsMinor, launchSavingsMinor } : rentHomeStayForGuests(totalMinor, savingsMinor, guests, launchSavingsMinor);
    const mapLocation = rentHomePublicMapLocation(building);
    const approximateLocation: [number, number] | null = mapLocation
      ? [Number(mapLocation[0].toFixed(3)), Number(mapLocation[1].toFixed(3))]
      : /equipetrol/i.test(listing.details.area) ? [-17.766, -63.196] : null;
    return { ...listing, ...quote, mapLocation, approximateLocation, distances: approximateLocation ? rentHomeLandmarkDistances(approximateLocation) : [] };
  });
  return NextResponse.json({ listings, groups, groupCount: alternatives.length }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  const ip = request.headers.get("x-real-ip") ?? "unknown";
  if (!checkRateLimit(`renthome-request:${ip}`, 12, 3600).ok) {
    return NextResponse.json({ error: "Intenta nuevamente más tarde." }, { status: 429 });
  }
  const body = await request.json().catch(() => null);
  const guestName = typeof body?.guestName === "string" ? body.guestName.trim() : "";
  const phone = normalizePhone(body?.phone);
  const groupInput: unknown = body?.units;
  const isGroup = groupInput !== undefined;
  if (!body || (!isGroup && !Number.isSafeInteger(body.propertyId)) || !Number.isSafeInteger(body.totalMinor) ||
    guestName.length < 2 || guestName.length > 120 || !phone) {
    return NextResponse.json({ error: "Revisa tu nombre y tu número de WhatsApp." }, { status: 400 });
  }
  let query;
  try { query = rentHomeDates(body); }
  catch (error) { return NextResponse.json({ error: (error as Error).message }, { status: 400 }); }
  let requestedUnits: { propertyId: number; totalMinor: number }[] = [];
  if (isGroup) {
    if (!Array.isArray(groupInput) || groupInput.length < 2 || groupInput.length > 3 ||
      groupInput.some((unit) => !Number.isSafeInteger(unit?.propertyId) || !Number.isSafeInteger(unit?.totalMinor))) {
      return NextResponse.json({ error: "Selecciona dos o tres departamentos válidos." }, { status: 400 });
    }
    requestedUnits = groupInput;
  }
  const options = await rentHomeCatalog(query, isGroup);
  const option = options.find((item) => item.id === body.propertyId);
  const group = isGroup ? quoteRentHomeGroup(requestedUnits.flatMap((unit) => {
    const match = options.find((item) => item.id === unit.propertyId);
    return match ? [match] : [];
  }), query.guests ?? 0) : null;
  const singleTotal = option?.totalMinor == null ? null : rentHomeStayForGuests(option.totalMinor, option.savingsMinor, query.guests!).totalMinor;
  const totalMinor = isGroup ? group?.totalMinor : singleTotal;
  const propertyId = isGroup ? group?.units[0].propertyId : option?.id;
  if (!propertyId || totalMinor == null || totalMinor !== body.totalMinor ||
    (isGroup && (group?.units.length !== requestedUnits.length ||
      group.units.some((unit, index) => unit.totalMinor !== requestedUnits[index].totalMinor)))) {
    return NextResponse.json({ error: "La disponibilidad o el precio cambió. Vuelve a buscar para revisar la cotización." }, { status: 409 });
  }
  const code = `RH-${randomBytes(6).toString("hex").toUpperCase()}`;
  const today = boliviaDateString();
  try {
    await prisma.$transaction(async (db) => {
      // Acquire the SQLite write lock before checking for competing submissions.
      const created = await db.rentHomeRequest.create({ data: {
        code, requestedPropertyId: propertyId, checkIn: query.checkIn, checkOut: query.checkOut,
        guests: query.guests!, guestName, phone, totalMinor,
        ...(group ? { units: { create: group.units.map(({ propertyId, guests, totalMinor }) => ({ propertyId, guests, totalMinor })) } } : {}),
      }, select: { id: true } });
      const existing = await db.rentHomeRequest.findMany({
        where: {
          id: { not: created.id },
          phone: { in: phoneVariants(phone) },
          OR: [{ state: "pending", checkOut: { gt: today } }, { state: "confirmed", reservationId: { not: null } }],
        },
        select: { state: true, reservationId: true, requestedPropertyId: true, checkIn: true, checkOut: true,
          units: { select: { propertyId: true, reservationId: true } } },
      });
      const pending = existing.filter((item) => item.state === "pending");
      const propertyIds = group ? group.units.map((unit) => unit.propertyId) : [propertyId];
      if (query.nights === 1) {
        for (const id of propertyIds) {
          if (!(await rentHomeAvailability(db, id, query))) {
            throw new RequestConflict("availability_changed", "La opción de una noche ya no está disponible. Vuelve a buscar para ver las fechas vigentes.");
          }
        }
      }
      if (pending.some((item) => item.checkIn === query.checkIn && item.checkOut === query.checkOut &&
        (propertyIds.includes(item.requestedPropertyId) || item.units.some((unit) => propertyIds.includes(unit.propertyId))))) {
        throw new RequestConflict("duplicate_request", "Ya hay una solicitud pendiente con este WhatsApp para el mismo alojamiento y fechas.");
      }
      if (body.confirmAnother === true) return;
      const confirmedIds = existing.flatMap((item) => item.state === "confirmed"
        ? [item.reservationId, ...item.units.map((unit) => unit.reservationId)].filter((id) => id !== null) : []);
      const active = pending.length > 0 || (confirmedIds.length > 0 && await db.reservation.findFirst({
        where: { id: { in: confirmedIds }, status: "confirmed", checkOut: { gt: new Date(`${today}T00:00:00Z`) } },
        select: { id: true },
      }));
      if (active) throw new RequestConflict("active_request", "Ya hay una solicitud o reserva vigente con este número de WhatsApp. ¿Quieres enviar otra?");
    });
  } catch (error) {
    if (error instanceof RequestConflict) return NextResponse.json({ code: error.code, error: error.message }, { status: 409 });
    console.error("RentHome request creation failed", error);
    return NextResponse.json({ error: "No se pudo registrar la solicitud. Intenta nuevamente." }, { status: 500 });
  }
  const shortDate = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
  if (pushConfig()) after(() => notifyRentHome("administrators", {
    title: "Nueva reserva preconfirmada",
    body: "Hay una solicitud pendiente de revisión en DeptosBO.",
    path: "/dashboard?view=booking",
    tag: "preconfirmada-" + code,
  }).catch(() => console.warn("No se pudo enviar el aviso de preconfirmación.")));
  const message = `Hola, quiero confirmar mi reserva ${code}${group ? ` de ${group.units.length} departamentos para ${query.guests} huéspedes` : ""}. Mi fecha de ingreso es el ${shortDate(query.checkIn)} y mi fecha de salida es el ${shortDate(query.checkOut)}.`;
  return NextResponse.json({ code, totalMinor, whatsapp: `${rentHomeWhatsApp}?text=${encodeURIComponent(message)}` }, { status: 201 });
}
