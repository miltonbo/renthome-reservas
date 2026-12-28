import { damageReportHref } from "@/lib/damage-report";
import { boliviaDateString } from "@/lib/messaging-availability";
import { prisma } from "@/lib/prisma";
import { rentHomeOwner } from "@/lib/renthome";
import { notifyRentHome, pushConfig } from "@/lib/renthome-push";
import { listTurnovers } from "@/lib/renthome-turnovers";

export async function siteRepairDepartures(ownerId: number, date: string, propertyIds: number[]) {
  if (!propertyIds.length) return new Set<number>();
  const rows = await listTurnovers(ownerId, date, undefined, { propertyIds: [...new Set(propertyIds)] });
  return new Set(rows.filter((row) => row.occupancy === "checkout-pending").map((row) => row.id));
}

const boliviaHour = new Intl.DateTimeFormat("en-GB", { timeZone: "America/La_Paz", hour: "2-digit", hourCycle: "h23" });

export async function sendSiteRepairNotices(now = new Date()) {
  const ownerId = rentHomeOwner();
  if (!ownerId || !pushConfig() || Number(boliviaHour.format(now)) < 7) return;
  const date = boliviaDateString(now);
  const pending = {
    deletedAt: null, repairStatus: "pending", siteRepairRequestedAt: { lte: now }, siteRepairCheckoutDate: null,
    OR: [{ siteRepairNotifiedDate: null }, { siteRepairNotifiedDate: { not: date } }],
  };
  const reports = await prisma.damageReport.findMany({
    where: { ...pending, property: { userId: ownerId, isPaused: false } },
    select: { id: true, authorId: true, propertyId: true, property: { select: { name: true } } },
  });
  const departures = await siteRepairDepartures(ownerId, date, reports.map((report) => report.propertyId));
  for (const report of reports) {
    if (!departures.has(report.propertyId)) continue;
    const claimed = await prisma.damageReport.updateMany({
      where: { ...pending, id: report.id, propertyId: report.propertyId },
      data: { siteRepairNotifiedDate: date },
    });
    if (!claimed.count) continue;
    const message = {
      title: `Hoy sale un huésped de ${report.property.name}`,
      body: "Coordina la reparación del daño reportado.",
      path: damageReportHref(report.id),
      tag: `site-repair-${report.id}-${date}`,
    };
    const deliveries = await Promise.allSettled([
      notifyRentHome("administrators", message, report.propertyId),
      ...(report.authorId !== null ? [notifyRentHome("supervisors", message, report.propertyId, report.authorId)] : []),
    ]);
    if (deliveries.some((delivery) => delivery.status === "rejected")) {
      console.warn("No se pudo procesar un aviso de reparación en sitio.", report.id);
    }
  }
}
