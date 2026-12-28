import { after } from "next/server";
import { prisma } from "@/lib/prisma";
import { boliviaDateString } from "@/lib/messaging-availability";
import { getRentHomeCleaningContext, validCleaningDate } from "@/lib/renthome-cleaning-access";
import { damageProperties, damageReports, findDamageStay, type DamageContext } from "@/lib/damage-access";
import { damagePaymentOptions, damageRepairOptions, maxDamageUploadBytes } from "@/lib/damage-report";
import { InvalidEvidence, maintainDamageEvidence, prepareDamageEvidence, removeEvidenceFiles, validEvidenceId } from "@/lib/damage-evidence";
import { siteRepairDepartures } from "@/lib/site-repair-notices";

const denied = () => Response.json({ error: "Acceso restringido." }, { status: 403 });
const errorResponse = (error: string, status = 400) => Response.json({ error }, { status });
const maintain = () => after(() => maintainDamageEvidence().catch(console.error));
const noStore = { "Cache-Control": "private, no-store" };
const idFrom = (request: Request) => Number(new URL(request.url).searchParams.get("id"));

export async function GET(request: Request) {
  const ctx = await getRentHomeCleaningContext();
  if (!ctx) return denied();
  const params = new URL(request.url).searchParams;
  if (params.has("preview")) {
    const date = params.get("date");
    const propertyId = Number(params.get("propertyId"));
    if (!Number.isSafeInteger(propertyId) || !validCleaningDate(date)) return errorResponse("Selecciona una fecha y un departamento.");
    if (!await prisma.property.findFirst({ where: { id: propertyId, ...damageProperties(ctx) }, select: { id: true } })) return denied();
    const stay = await findDamageStay(propertyId, date);
    return Response.json({ guestName: stay.guestName, channel: stay.channel }, { headers: noStore });
  }
  maintain();
  const alertsOnly = params.has("alerts");
  if (alertsOnly && ctx.supervisor) return denied();
  const [properties, reports] = await Promise.all([
    alertsOnly ? [] : prisma.property.findMany({ where: damageProperties(ctx), select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.damageReport.findMany({
      where: { ...damageReports(ctx), ...(alertsOnly && { status: { not: "resolved" } }) },
      orderBy: { createdAt: "desc" },
      select: {
        id: true, propertyId: true, property: { select: { name: true } },
        authorId: true, incidentDate: true, description: true, status: true,
        guestName: true, channel: true, createdAt: true, updatedAt: true,
        siteRepairRequestedAt: true, siteRepairCheckoutDate: true, siteRepairAssignee: true, repairStatus: true,
        ...(!ctx.supervisor && { reservationId: true, paymentStatus: true, resolutionNote: true, resolvedAt: true }),
        evidence: {
          where: { removedAt: null, expiresAt: { gt: new Date() } },
          select: { id: true, kind: true, status: true, expiresAt: true },
        },
      },
    }),
  ]);
  const today = boliviaDateString();
  const pendingRepairs = reports.filter((report) => report.repairStatus === "pending" && report.siteRepairRequestedAt && !report.siteRepairCheckoutDate);
  const departures = await siteRepairDepartures(ctx.ownerId, today, pendingRepairs.map((report) => report.propertyId));
  return Response.json({
    today, properties,
    siteRepairReminderIds: pendingRepairs.filter((report) => departures.has(report.propertyId)).map((report) => report.id),
    reports: reports.map(({ authorId, ...report }) => ({ ...report, canEdit: !ctx.supervisor || authorId === ctx.user.userId })),
  }, { headers: noStore });
}

async function saveReport(request: Request, ctx: DamageContext, id?: number) {
  if (Number(request.headers.get("content-length")) > maxDamageUploadBytes + 128 * 1024) return errorResponse("Las evidencias deben ocupar hasta 18 MB en total.", 413);
  const current = id ? await prisma.damageReport.findFirst({
    where: { id, ...damageReports(ctx) }, include: { evidence: { where: { removedAt: null, expiresAt: { gt: new Date() } } } },
  }) : null;
  if (id && !current) return errorResponse("Reporte no encontrado.", 404);
  const form = await request.formData().catch(() => null);
  if (!form) return errorResponse("No se pudo leer el formulario.");
  const propertyId = Number(form.get("propertyId"));
  const incidentDate = form.get("incidentDate");
  const description = String(form.get("description") ?? "").trim();
  if (!validCleaningDate(incidentDate) || incidentDate > boliviaDateString() || !description || description.length > 4000) {
    return errorResponse("Revisa la fecha y escribe una descripción de hasta 4000 caracteres.");
  }
  if (!Number.isSafeInteger(propertyId) || !await prisma.property.findFirst({
    where: { id: propertyId, ...damageProperties(ctx) }, select: { id: true },
  })) return denied();

  const files = form.getAll("evidence").filter((item): item is File => typeof item !== "string" && item.size > 0);
  const removed = new Set(form.getAll("remove").map(String));
  const existing = current?.evidence || [];
  if ([...removed].some((key) => !validEvidenceId(key) || !existing.some(({ id }) => id === key))) {
    return errorResponse("Las evidencias cambiaron. Vuelve a abrir el reporte.", 409);
  }
  const kept = existing.filter(({ id }) => !removed.has(id));
  if (kept.filter(({ kind }) => kind === "photo").length + files.filter((file) => file.type.startsWith("image/")).length > 5 ||
      kept.filter(({ kind }) => kind === "video").length + files.filter((file) => file.type.startsWith("video/")).length > 1) {
    return errorResponse("Adjunta hasta 5 fotos y 1 video.");
  }
  const stay = current?.propertyId === propertyId && current.incidentDate === incidentDate
    ? {} : await findDamageStay(propertyId, incidentDate);
  let prepared: Awaited<ReturnType<typeof prepareDamageEvidence>> = [];
  try {
    prepared = await prepareDamageEvidence(files);
    const reportId = await prisma.$transaction(async (db) => {
      const data = {
        propertyId, incidentDate, description, ...stay,
        ...(current?.siteRepairRequestedAt && current.repairStatus === "pending" && current.propertyId !== propertyId && {
          siteRepairRequestedAt: new Date(), siteRepairCheckoutDate: null, siteRepairAssignee: null, siteRepairNotifiedDate: null,
        }),
      };
      if (!current) return (await db.damageReport.create({
        data: { ...data, authorId: ctx.user.userId, evidence: { create: prepared } }, select: { id: true },
      })).id;
      const update = await db.damageReport.updateMany({
        where: { id: current.id, updatedAt: current.updatedAt, deletedAt: null }, data,
      });
      if (!update.count) return null;
      if (removed.size) await db.damageEvidence.updateMany({ where: { reportId: current.id, id: { in: [...removed] } }, data: { removedAt: new Date() } });
      if (prepared.length) await db.damageEvidence.createMany({ data: prepared.map((item) => ({ ...item, reportId: current.id })) });
      return current.id;
    });
    if (!reportId) {
      await Promise.allSettled(prepared.map(({ id }) => removeEvidenceFiles(id)));
      return errorResponse("El reporte cambió. Vuelve a abrirlo antes de guardar.", 409);
    }
    maintain();
    return Response.json({ id: reportId }, { status: current ? 200 : 201 });
  } catch (error) {
    await Promise.allSettled(prepared.map(({ id }) => removeEvidenceFiles(id)));
    if (error instanceof InvalidEvidence) return errorResponse(error.message);
    console.error("Damage report save failed", error);
    return errorResponse("No se pudo guardar el reporte.", 500);
  }
}

export async function POST(request: Request) {
  const ctx = await getRentHomeCleaningContext();
  return ctx ? saveReport(request, ctx) : denied();
}

export async function PATCH(request: Request) {
  const ctx = await getRentHomeCleaningContext();
  if (!ctx) return denied();
  const id = idFrom(request);
  if (!Number.isSafeInteger(id) || id < 1) return errorResponse("Reporte no válido.");
  if (request.headers.get("content-type")?.startsWith("multipart/form-data")) return saveReport(request, ctx, id);
  if (ctx.supervisor) return denied();
  const body = await request.json().catch(() => null);
  const paymentStatus = body?.paymentStatus;
  const repairStatus = body?.repairStatus;
  const siteRepair = body?.siteRepair;
  const assignee = body?.siteRepairAssignee;
  if ((siteRepair !== undefined && typeof siteRepair !== "boolean")
    || (assignee !== undefined && (typeof assignee !== "string" || assignee.trim().length > 120))) {
    return errorResponse("Revisa el responsable de la reparación en sitio.");
  }
  const resolutionNote = typeof body?.resolutionNote === "string" ? body.resolutionNote.trim() : "";
  if (!Object.hasOwn(damagePaymentOptions, paymentStatus) || !Object.hasOwn(damageRepairOptions, repairStatus) || resolutionNote.length > 2000) {
    return errorResponse("Revisa el estado de pago, la reparación y la nota.");
  }
  const current = await prisma.damageReport.findFirst({
    where: { id, ...damageReports(ctx) },
    select: { resolvedAt: true, updatedAt: true, siteRepairRequestedAt: true, siteRepairAssignee: true },
  });
  if (!current) return errorResponse("Reporte no encontrado.", 404);
  const resolved = paymentStatus !== "pending" && repairStatus !== "pending";
  const result = await prisma.damageReport.updateMany({
    where: { id, updatedAt: current.updatedAt, deletedAt: null },
    data: {
      paymentStatus, repairStatus, resolutionNote: resolutionNote || null,
      status: resolved ? "resolved" : "in_progress", resolvedAt: resolved ? current.resolvedAt ?? new Date() : null,
      ...(siteRepair === false && { siteRepairRequestedAt: null, siteRepairCheckoutDate: null, siteRepairAssignee: null, siteRepairNotifiedDate: null }),
      ...(siteRepair === true && {
        siteRepairRequestedAt: current.siteRepairRequestedAt ?? new Date(),
        siteRepairAssignee: assignee === undefined ? current.siteRepairAssignee : assignee.trim() || null,
      }),
    },
  });
  return result.count ? Response.json({ id }) : errorResponse("El reporte cambió. Intenta de nuevo.", 409);
}

export async function DELETE(request: Request) {
  const ctx = await getRentHomeCleaningContext();
  if (!ctx) return denied();
  const id = idFrom(request);
  if (!Number.isSafeInteger(id) || id < 1) return errorResponse("Reporte no válido.");
  const result = await prisma.damageReport.updateMany({ where: { id, ...damageReports(ctx) }, data: { deletedAt: new Date() } });
  if (!result.count) return errorResponse("Reporte no encontrado.", 404);
  maintain();
  return Response.json({ id });
}
