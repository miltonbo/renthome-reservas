import { after } from "next/server";
import { prisma } from "@/lib/prisma";
import { boliviaDateString } from "@/lib/messaging-availability";
import { cleaningPropertyScope, getRentHomeCleaningContext, validCleaningDate, validManualCleaningId } from "@/lib/renthome-cleaning-access";
import { notifyRentHome, pushConfig } from "@/lib/renthome-push";

const titles = {
  schedule: "Limpieza manual programada en ",
  reschedule: "Limpieza manual reprogramada en ",
  cancel: "Limpieza manual cancelada en ",
  complete: "Limpieza manual realizada en ",
  reopen: "Limpieza manual pendiente en ",
} as const;

export async function POST(request: Request) {
  const ctx = await getRentHomeCleaningContext();
  if (!ctx) return Response.json({ error: "Acceso restringido." }, { status: 403 });
  const body = await request.json().catch(() => null);
  const action: unknown = body?.action;
  const { id, propertyId, date, time, updatedAt } = body ?? {};
  if (!validManualCleaningId(id) ||
    (action !== "schedule" && action !== "reschedule" && action !== "cancel" && action !== "complete" && action !== "reopen")) {
    return Response.json({ error: "La acción no es válida." }, { status: 400 });
  }
  const scheduling = action === "schedule" || action === "reschedule";
  const supervisorAction = action === "complete" || action === "reopen";
  if (ctx.supervisor !== supervisorAction) return Response.json({ error: "Tu rol no permite esta acción." }, { status: 403 });
  const today = boliviaDateString();
  if (scheduling && (!validCleaningDate(date) || date < today)) {
    return Response.json({ error: "Elige una fecha desde hoy." }, { status: 400 });
  }
  if (scheduling && (typeof time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) {
    return Response.json({ error: "Elige una hora válida para la limpieza." }, { status: 400 });
  }

  const scope = cleaningPropertyScope(ctx.ownerId, ctx.scope);
  const where = { id, property: scope };
  let appointment: { propertyId: number; property: { name: string }; date: string; time: string };
  if (action === "schedule") {
    if (!Number.isSafeInteger(propertyId)) return Response.json({ error: "Elige un departamento." }, { status: 400 });
    const property = await prisma.property.findFirst({ where: { ...scope, id: propertyId }, select: { name: true } });
    if (!property) return Response.json({ error: "El departamento no está disponible en esta agenda." }, { status: 404 });
    try {
      await prisma.rentHomeManualCleaning.create({ data: { id, propertyId, date, time } });
    } catch (error) {
      if ((error as { code?: string }).code !== "P2002") throw error;
      const existing = await prisma.rentHomeManualCleaning.findFirst({ where: { ...where, propertyId, date, time, cancelledAt: null },
        select: { id: true } });
      return existing ? Response.json({ date }) : Response.json({ error: "La solicitud ya fue procesada. Actualiza la agenda." }, { status: 409 });
    }
    appointment = { propertyId, property, date, time };
  } else {
    const previous = await prisma.rentHomeManualCleaning.findFirst({ where, include: { property: { select: { name: true } } } });
    if (!previous || previous.cancelledAt) return Response.json({ error: "Esta limpieza ya no está en la agenda." }, { status: 404 });
    if (previous.updatedAt.toISOString() !== updatedAt) {
      return Response.json({ error: "La limpieza cambió. Actualiza la agenda y vuelve a intentarlo." }, { status: 409 });
    }
    if (!supervisorAction && previous.completedAt) return Response.json({ error: "Supervisión debe reabrir esta limpieza antes de cambiarla." }, { status: 409 });
    if (action === "complete" && previous.date > today) return Response.json({ error: "La fecha de la limpieza todavía no llegó." }, { status: 409 });
    if ((action === "complete" && previous.completedAt) || (action === "reopen" && !previous.completedAt) ||
      (action === "reschedule" && previous.date === date && previous.time === time)) return Response.json({ date: previous.date });

    const now = new Date();
    const { count } = await prisma.rentHomeManualCleaning.updateMany({
      where: { ...where, cancelledAt: null, updatedAt: previous.updatedAt, completedAt: previous.completedAt },
      data: action === "reschedule" ? { date, time }
        : action === "cancel" ? { cancelledAt: now }
        : { completedAt: action === "complete" ? now : null },
    });
    if (!count) return Response.json({ error: "La limpieza cambió. Actualiza la agenda y vuelve a intentarlo." }, { status: 409 });
    appointment = action === "reschedule" ? { ...previous, date, time } : previous;
  }

  if (pushConfig()) after(async () => {
    try {
      const { date, time, property, propertyId } = appointment;
      await notifyRentHome(supervisorAction ? "administrators" : "supervisors", {
        title: titles[action] + property.name,
        body: date.slice(8, 10) + "/" + date.slice(5, 7) + (time ? " a las " + time : ""),
        path: "/dashboard?view=cleaning&turnoverDate=" + date + (action === "complete" ? "&turnoverTab=ready" : "") + "#renthome-turnovers",
        tag: "manual-cleaning-" + id,
      }, propertyId);
    } catch {
      console.warn("No se pudo enviar el aviso de limpieza manual.");
    }
  });
  return Response.json({ date: appointment.date }, { status: action === "schedule" ? 201 : 200 });
}
