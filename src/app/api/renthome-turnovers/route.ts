import { after } from "next/server";
import { prisma } from "@/lib/prisma";
import { addDateDays, boliviaDateString } from "@/lib/messaging-availability";
import { listTurnovers } from "@/lib/renthome-turnovers";
import { notifyRentHome, pushConfig, supervisorRole } from "@/lib/renthome-push";
import { parseCleaningPersonName } from "@/lib/cleaning-person-name";
import { cleaningPropertyScope, getRentHomeCleaningContext, validCleaningDate, validManualCleaningId } from "@/lib/renthome-cleaning-access";
import { canConfirmTurnoverCheckout, parseCheckoutStay } from "@/lib/renthome-turnover-checkout";
import { manualOrderKey, moveCleaningPriority, pendingCleaningOrder, readCleaningAgendaOrder, turnoverOrderKey } from "@/lib/cleaning-agenda-order";

const boliviaHour = new Intl.DateTimeFormat("en-GB", { timeZone: "America/La_Paz", hour: "numeric", hourCycle: "h23" });

function checkoutWindow(now: Date) {
  const today = boliviaDateString(now);
  return { today, checkoutThrough: Number(boliviaHour.format(now)) >= 16 ? addDateDays(today, 1) : today };
}

export async function GET(request: Request) {
  const ctx = await getRentHomeCleaningContext();
  if (!ctx) return Response.json({ error: "Acceso restringido." }, { status: 403 });
  const { today, checkoutThrough } = checkoutWindow(new Date());
  const params = new URL(request.url).searchParams;
  const date = params.get("date") ?? today;
  if (!validCleaningDate(date)) return Response.json({ error: "La fecha no es válida." }, { status: 400 });
  if (params.has("checkoutProperty")) {
    if (ctx.supervisor) return Response.json({ error: "Tu rol no permite confirmar salidas." }, { status: 403 });
    const propertyId = Number(params.get("checkoutProperty"));
    const checkoutStay = parseCheckoutStay(params.has("reservationId") ? { reservationId: Number(params.get("reservationId")) }
      : { platform: params.get("platform"), uid: params.get("uid") });
    if (!Number.isSafeInteger(propertyId) || propertyId <= 0 || !checkoutStay) {
      return Response.json({ error: "La estadía no es válida." }, { status: 400 });
    }
    const [row] = await listTurnovers(ctx.ownerId, date, ctx.scope, { propertyId, checkoutStay });
    const state = date > checkoutThrough || !row?.departureMatches ? "unavailable"
      : row.checkoutAt ? "confirmed" : row.readyAt ? "ready" : canConfirmTurnoverCheckout(row) ? "pending" : "unavailable";
    return Response.json({ state }, { headers: { "Cache-Control": "private, no-store" } });
  }
  const propertyScope = cleaningPropertyScope(ctx.ownerId, ctx.scope);
  const [rows, supervisorDevices, people, manualCleanings, properties, savedOrder] = await Promise.all([
    listTurnovers(ctx.ownerId, date, ctx.scope, { includeGuests: ctx.user.role === "superadmin" && !ctx.user.impersonatorId }),
    ctx.supervisor ? undefined : prisma.pushSubscription.count({
      where: { user: { role: supervisorRole, suspendedAt: null } },
    }),
    ctx.supervisor ? prisma.cleaner.findMany({
      where: { ownerUserId: ctx.ownerId, normalizedName: { not: null } },
      select: { id: true, name: true }, orderBy: { name: "asc" },
    }) : undefined,
    prisma.rentHomeManualCleaning.findMany({
      where: { property: propertyScope, date, cancelledAt: null },
      select: { id: true, propertyId: true, date: true, time: true, priority: true, updatedAt: true, completedAt: true,
        property: { select: { name: true } }, cleaner: { select: { id: true, name: true } } },
      orderBy: [{ property: { name: "asc" } }, { id: "asc" }],
    }),
    ctx.supervisor ? undefined : prisma.property.findMany({
      where: propertyScope, select: { id: true, name: true }, orderBy: { name: "asc" },
    }),
    prisma.cleaningAgendaOrder.findUnique({ where: { ownerId_date: { ownerId: ctx.ownerId, date } }, select: { keysJson: true } }),
  ]);
  const priorityOrder = pendingCleaningOrder(rows, manualCleanings, readCleaningAgendaOrder(savedOrder?.keysJson));
  return Response.json({ today, checkoutThrough, date, rows, people, manualCleanings, properties, priorityOrder,
    supervisorSubscribed: supervisorDevices === undefined ? undefined : supervisorDevices > 0 }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

async function reorderCleanings(ctx: NonNullable<Awaited<ReturnType<typeof getRentHomeCleaningContext>>>, body: {
  date?: unknown; key?: unknown; neighbor?: unknown; direction?: unknown;
}) {
  if (ctx.supervisor) return Response.json({ error: "Solo administración puede cambiar la prioridad." }, { status: 403 });
  const { date, key, neighbor, direction } = body;
  if (!validCleaningDate(date) || typeof key !== "string" || typeof neighbor !== "string" || key.length > 48 || neighbor.length > 48 ||
    (direction !== 1 && direction !== -1)) {
    return Response.json({ error: "La prioridad o la limpieza no es válida." }, { status: 400 });
  }
  const scope = { ownerId: ctx.ownerId, date };
  const [rows, manual, saved, accessible] = await Promise.all([
    listTurnovers(ctx.ownerId, date),
    prisma.rentHomeManualCleaning.findMany({ where: { property: cleaningPropertyScope(ctx.ownerId), date, cancelledAt: null, completedAt: null },
      select: { id: true, propertyId: true, priority: true, completedAt: true, property: { select: { name: true } } } }),
    prisma.cleaningAgendaOrder.findUnique({ where: { ownerId_date: scope }, select: { keysJson: true } }),
    ctx.scope === ctx.ownerId ? undefined : prisma.property.findMany({ where: cleaningPropertyScope(ctx.ownerId, ctx.scope), select: { id: true } }),
  ]);
  const current = pendingCleaningOrder(rows, manual, readCleaningAgendaOrder(saved?.keysJson));
  const allowed = accessible && new Set(accessible.map(({ id }) => id));
  const visible = allowed ? new Set([
    ...rows.filter(({ id }) => allowed.has(id)).map(({ id }) => turnoverOrderKey(id)),
    ...manual.filter(({ propertyId }) => allowed.has(propertyId)).map(({ id }) => manualOrderKey(id)),
  ]) : new Set(current);
  const moved = moveCleaningPriority(current, visible, key, neighbor, direction);
  const conflict = () => Response.json({ error: "El orden de la agenda cambió. Actualízala y vuelve a intentarlo." }, { status: 409 });
  if (!moved) return conflict();
  const keysJson = JSON.stringify(moved.order);
  if (saved) {
    const { count } = await prisma.cleaningAgendaOrder.updateMany({ where: { ...scope, keysJson: saved.keysJson }, data: { keysJson } });
    if (!count) return conflict();
  } else {
    try {
      await prisma.cleaningAgendaOrder.create({ data: { ...scope, keysJson } });
    } catch (error) {
      if ((error as { code?: string }).code !== "P2002") throw error;
      return conflict();
    }
  }
  return Response.json({ position: moved.position });
}

export async function PATCH(request: Request) {
  const ctx = await getRentHomeCleaningContext();
  if (!ctx) return Response.json({ error: "Acceso restringido." }, { status: 403 });
  const body = await request.json().catch(() => null);
  if (body?.action === "priority") return reorderCleanings(ctx, body);
  if (!ctx.supervisor) return Response.json({ error: "Solo supervisión puede asignar limpiezas." }, { status: 403 });
  const { propertyId, date, manualId, cleanerId, name } = body ?? {};
  if (!Number.isSafeInteger(propertyId) || !validCleaningDate(date) || (manualId !== undefined && !validManualCleaningId(manualId))
    || (cleanerId !== undefined && (!Number.isSafeInteger(cleanerId) || cleanerId <= 0 || name !== undefined))) {
    return Response.json({ error: "La asignación no es válida." }, { status: 400 });
  }
  const newPerson = cleanerId === undefined ? parseCleaningPersonName(name) : null;
  if (cleanerId === undefined && !newPerson) {
    return Response.json({ error: "Escribe un nombre de al menos dos palabras, usando letras." }, { status: 400 });
  }
  const manualWhere = { id: manualId, propertyId, date, cancelledAt: null, property: cleaningPropertyScope(ctx.ownerId) };
  const exists = manualId !== undefined
    ? await prisma.rentHomeManualCleaning.findFirst({ where: manualWhere, select: { id: true } })
    : (await listTurnovers(ctx.ownerId, date)).find((row) => row.id === propertyId && (row.scheduled || row.readyAt));
  if (!exists) {
    return Response.json({ error: "No hay una limpieza en este departamento para la fecha elegida." }, { status: 404 });
  }
  const staleAssignment = new Error("Manual cleaning changed");
  const cleaner = await prisma.$transaction(async (db) => {
    const person = newPerson ? await db.cleaner.upsert({
      where: { ownerUserId_normalizedName: { ownerUserId: ctx.ownerId, normalizedName: newPerson.normalizedName } },
      create: { ownerUserId: ctx.ownerId, ...newPerson },
      update: { normalizedName: newPerson.normalizedName },
      select: { id: true, name: true },
    }) : await db.cleaner.findFirst({
      where: { id: cleanerId, ownerUserId: ctx.ownerId, normalizedName: { not: null } },
      select: { id: true, name: true },
    });
    if (!person) return null;
    if (manualId !== undefined) {
      const { count } = await db.rentHomeManualCleaning.updateMany({ where: manualWhere, data: { cleanerId: person.id } });
      if (!count) throw staleAssignment;
      return person;
    }
    const data = { cleanerId: person.id, assignedBy: ctx.user.userId, assignedAt: new Date() };
    await db.cleaningWorkAssignment.upsert({
      where: { propertyId_date: { propertyId, date } },
      create: { propertyId, date, ...data }, update: data,
    });
    return person;
  }).catch((error) => {
    if (error === staleAssignment) return undefined;
    throw error;
  });
  if (cleaner === undefined) return Response.json({ error: "La limpieza cambió. Actualiza la agenda y vuelve a intentarlo." }, { status: 409 });
  return cleaner ? Response.json({ cleaner }) : Response.json({ error: "Esta persona no figura en el equipo de RentHome." }, { status: 404 });
}

export async function POST(request: Request) {
  const ctx = await getRentHomeCleaningContext();
  if (!ctx) return Response.json({ error: "Acceso restringido." }, { status: 403 });
  const body = await request.json().catch(() => null);
  const { propertyId, date, action, stay } = body ?? {};
  const checkoutStay = stay === undefined ? undefined : parseCheckoutStay(stay);
  if (!Number.isSafeInteger(propertyId) || !validCleaningDate(date)
    || !["checkout", "undo-checkout", "ready", "reopen"].includes(action)
    || (stay !== undefined && (action !== "checkout" || !checkoutStay))) {
    return Response.json({ error: "La acción o fecha no es válida." }, { status: 400 });
  }
  const cleaningAction = action === "ready" || action === "reopen";
  const now = new Date();
  const { today, checkoutThrough } = checkoutWindow(now);
  if (date > (cleaningAction ? today : checkoutThrough)) {
    return Response.json({ error: "La acción todavía no está disponible para esta fecha." }, { status: 400 });
  }
  if (ctx.supervisor !== cleaningAction) {
    return Response.json({ error: "Tu rol no permite esta acción." }, { status: 403 });
  }
  const row = (await listTurnovers(ctx.ownerId, date, ctx.scope, { propertyId, checkoutStay: checkoutStay ?? undefined }))
    .find((item) => item.id === propertyId);
  if (!row) return Response.json({ error: "La salida ya no figura para esta fecha." }, { status: 404 });
  if (checkoutStay && !row.departureMatches) return Response.json({ error: "La reserva seleccionada ya no corresponde a esta salida." }, { status: 409 });
  let changed = false;
  const pendingSiteRepairs = {
    propertyId, deletedAt: null, repairStatus: "pending", siteRepairRequestedAt: { lte: now },
  };
  if (action === "undo-checkout") {
    if (!row.checkoutAt) return Response.json({ ok: true });
    if (row.readyAt) return Response.json({ error: "Supervisión debe reabrir la limpieza antes de corregir la salida." }, { status: 409 });
    changed = await prisma.$transaction(async (db) => {
      const result = await db.cleaningTurnover.deleteMany({
        where: { propertyId, date, checkoutAt: row.checkoutAt, readyAt: null },
      });
      if (!result.count) return false;
      await db.damageReport.updateMany({
        where: { ...pendingSiteRepairs, siteRepairCheckoutDate: date },
        data: { siteRepairCheckoutDate: null },
      });
      return true;
    });
    if (!changed) return Response.json({ error: "El estado cambió. Actualiza la agenda y vuelve a intentarlo." }, { status: 409 });
  } else if (action === "reopen") {
    if (!row.readyAt) return Response.json({ ok: true });
    changed = await prisma.$transaction(async (db) => {
      const previous = await db.cleaningTurnover.findUnique({ where: { propertyId_date: { propertyId, date } } });
      if (!previous?.readyAt) return false;
      const updated = await db.cleaningTurnover.updateMany({
        where: { propertyId, date, checkoutAt: row.checkoutAt, readyAt: row.readyAt },
        data: { readyAt: null, readyBy: null },
      });
      if (!updated.count) return false;
      if (previous.readyBy !== null) {
        await db.cleaningRecord.updateMany({
          where: { propertyId, date, status: "done", doneAt: previous.readyAt, doneByUserId: previous.readyBy },
          data: { status: "pending", doneAt: null, doneByUserId: null, updatedAt: now },
        });
      }
      return true;
    });
    if (!changed) return Response.json({ error: "El estado cambió. Actualiza la agenda y vuelve a intentarlo." }, { status: 409 });
  } else if (action === "checkout") {
    if (row.readyAt) return Response.json({ error: "La limpieza ya fue completada." }, { status: 409 });
    if (date > today && !row.departure) return Response.json({ error: "Solo se puede confirmar por adelantado la salida de un huésped." }, { status: 409 });
    if (!row.departure && !row.scheduled && !row.checkoutAt) return Response.json({ error: "No hay una salida o limpieza programada." }, { status: 409 });
    if (!row.checkoutAt && ["staying", "owner-use"].includes(row.occupancy)) {
      return Response.json({ error: "El calendario indica una estadía en curso. Revisa las fechas antes de liberar el departamento." }, { status: 409 });
    }
    if (canConfirmTurnoverCheckout(row)) {
      changed = await prisma.$transaction(async (db) => {
        const checkout = { checkoutAt: now, checkoutBy: ctx.user.userId };
        try {
          await db.cleaningTurnover.create({ data: { propertyId, date, ...checkout } });
        } catch (error) {
          if ((error as { code?: string }).code !== "P2002") throw error;
          const updated = await db.cleaningTurnover.updateMany({
            where: { propertyId, date, checkoutAt: null, readyAt: null }, data: checkout,
          });
          if (!updated.count) return false;
        }
        if (row.departure) {
          await db.damageReport.updateMany({
            where: { ...pendingSiteRepairs, siteRepairCheckoutDate: null },
            data: { siteRepairCheckoutDate: date },
          });
        }
        return true;
      });
    }
  } else {
    if (row.readyAt) return Response.json({ ok: true });
    if (!row.checkoutAt) {
      return Response.json({ error: "Administración debe confirmar la salida antes de marcar la limpieza como lista." }, { status: 409 });
    }
    if (!row.readyAt && !row.scheduled) return Response.json({ error: "La salida cambió. Revisa la agenda con administración." }, { status: 409 });
    changed = await prisma.$transaction(async (db) => {
      const result = await db.cleaningTurnover.updateMany({
        where: { propertyId, date, readyAt: null, checkoutAt: row.checkoutAt },
        data: { readyAt: now, readyBy: ctx.user.userId },
      });
      if (!result.count) return false;
      const data = { status: "done", doneAt: now, doneByUserId: ctx.user.userId };
      await db.cleaningRecord.upsert({
        where: { propertyId_date: { propertyId, date } },
        create: { propertyId, date, ...data }, update: { ...data, updatedAt: now },
      });
      return true;
    });
  }
  if (changed && (cleaningAction || row.scheduled) && pushConfig()) {
    const message = {
      title: action === "undo-checkout" ? "Se desmarcó la salida de " + row.name
        : action === "checkout" ? (date > today ? "Salida confirmada para la limpieza de mañana en " : "Ya se puede iniciar la limpieza de ") + row.name
        : action === "reopen" ? "Limpieza pendiente en " + row.name : row.name + " limpio y listo",
      body: "",
      path: "/dashboard?view=cleaning&turnoverDate=" + date + (action === "ready" ? "&turnoverTab=ready" : "") + "#renthome-turnovers",
      tag: (cleaningAction ? "ready" : "checkout") + "-" + propertyId + "-" + date,
    };
    after(async () => {
      try {
        await notifyRentHome(cleaningAction ? "administrators" : "supervisors", message, propertyId);
      } catch {
        console.warn("No se pudo enviar el aviso de limpieza.");
      }
    });
  }
  return Response.json({ ok: true });
}
