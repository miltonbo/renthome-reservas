import { getSession } from "@/lib/auth";
import { rentHomeOwner } from "@/lib/renthome";
import { boliviaDateString } from "@/lib/messaging-availability";
import { parseReservationDate } from "@/lib/reservation-dates";
import { loadCleaningReport } from "@/lib/renthome-cleaning-report";

export async function GET(request: Request) {
  const session = await getSession();
  if (session?.role !== "superadmin" || session.impersonatorId) {
    return Response.json({ error: "Acceso exclusivo para superadministración." }, { status: 403 });
  }
  const ownerId = rentHomeOwner();
  if (!ownerId) return Response.json({ error: "El entorno aún no tiene configurado el propietario de RentHome." }, { status: 503 });
  const params = new URL(request.url).searchParams;
  const period = params.get("period") ?? "week";
  const date = params.get("date") ?? boliviaDateString();
  if ((period !== "week" && period !== "month") || date.length !== 10 || !parseReservationDate(date)) {
    return Response.json({ error: "El periodo o la fecha no son válidos." }, { status: 400 });
  }
  return Response.json({ date, ...await loadCleaningReport(ownerId, date, period) }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
