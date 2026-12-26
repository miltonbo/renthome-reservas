import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { canManageProperty } from "@/lib/ownership";
import { prisma } from "@/lib/prisma";
import { reportDate } from "@/lib/owner-report";
import { ownerLodgingPaidInBobMinor } from "@/lib/owner-report-lodging";

const idIsValid = (id: number) => Number.isSafeInteger(id) && id > 0;
const date = (text: string | null) => {
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const value = new Date(`${text}T00:00:00Z`);
  return Number.isFinite(+value) && reportDate(value) === text ? value : null;
};
const noStore = { "Cache-Control": "private, no-store" };
const failure = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

async function ownerReportScope(request: NextRequest) {
  const session = await getSession();
  if (!session) return { error: failure("Inicia sesión para revisar el reporte.", 401) };
  const params = request.nextUrl.searchParams;
  const propertyId = Number(params.get("propertyId"));
  const from = date(params.get("from"));
  const to = date(params.get("to"));
  if (!idIsValid(propertyId) || !from || !to || from > to) return { error: failure("Selecciona un departamento y un período válido.", 400) };
  const toExclusive = new Date(+to + 86_400_000);
  if (!await canManageProperty(propertyId, session.userId, session.role)) return { error: failure("No tienes acceso a este departamento.", 403) };
  const property = await prisma.property.findFirst({
    where: { id: propertyId, financialModel: "owner_fee", isPaused: false }, select: { name: true },
  });
  if (!property) return { error: failure("El departamento no tiene un contrato de administración activo.", 404) };
  return { property, where: { propertyId, status: "confirmed", checkIn: { lt: toExclusive }, checkOut: { gte: from } } };
}

export async function GET(request: NextRequest) {
  const scope = await ownerReportScope(request);
  if (scope.error) return scope.error;
  const rows = await prisma.reservation.findMany({
    where: scope.where, orderBy: [{ checkIn: "asc" }, { id: "asc" }],
    select: {
      id: true, name: true, platform: true, checkIn: true, checkOut: true, nightlyPrice: true,
      totalPrice: true, priceCurrency: true, guaranteeAmount: true, settledManuallyAt: true,
      moneyMovements: { select: { id: true, type: true, amountMinor: true, currency: true, occurredAt: true } },
      ownerReportRate: { select: { nightlyMinor: true, currency: true } },
    },
  });
  return NextResponse.json({ property: scope.property.name, reservations: rows.map((row) => ({
    id: row.id, name: row.name, platform: row.platform, checkIn: reportDate(row.checkIn), checkOut: reportDate(row.checkOut),
    nightlyPrice: row.nightlyPrice, totalPrice: row.totalPrice, priceCurrency: row.priceCurrency,
    lodgingPaidBobMinor: ownerLodgingPaidInBobMinor(row), ownerReportRate: row.ownerReportRate,
    nights: Math.max(0, Math.round((+row.checkOut - +row.checkIn) / 86_400_000)),
  })) }, { headers: noStore });
}

export async function PUT(request: NextRequest) {
  const scope = await ownerReportScope(request);
  if (scope.error) return scope.error;
  const body = await request.json().catch(() => null);
  const reservationId = body?.reservationId;
  const nightlyMinor = body?.nightlyMinor;
  const declaredCurrency = body?.currency;
  if (!idIsValid(reservationId) || (nightlyMinor !== null &&
      (!Number.isSafeInteger(nightlyMinor) || nightlyMinor < 0 || nightlyMinor > 100_000_000))) {
    return failure("Ingresa una tarifa válida, con hasta dos decimales.", 400);
  }
  if (declaredCurrency !== undefined && declaredCurrency !== "BOB" && declaredCurrency !== "USD") {
    return failure("Selecciona Bs o USD para la tarifa declarada.", 400);
  }
  const result = await prisma.$transaction(async (db) => {
    const row = await db.reservation.findFirst({
      where: { ...scope.where, id: reservationId },
      select: { priceCurrency: true, ownerReportRate: { select: { currency: true } } },
    });
    if (!row) return undefined;
    if (nightlyMinor === null) {
      await db.ownerReportRate.deleteMany({ where: { reservationId } });
      return null;
    }
    const currency = declaredCurrency ?? row.ownerReportRate?.currency ?? (row.priceCurrency === "USD" ? "USD" : "BOB");
    return db.ownerReportRate.upsert({
      where: { reservationId }, create: { reservationId, nightlyMinor, currency }, update: { nightlyMinor, currency },
      select: { nightlyMinor: true, currency: true },
    });
  });
  if (result === undefined) return failure("La reserva no está disponible para este período.", 404);
  return NextResponse.json({ rate: result }, { headers: noStore });
}
