import { getSession } from "@/lib/auth";
import { rentHomeOwner } from "@/lib/renthome";
import { isRentHomeOperator, supervisorRole } from "@/lib/renthome-push";
import { parseReservationDate } from "@/lib/reservation-dates";

export async function getRentHomeCleaningContext() {
  const user = await getSession();
  const ownerId = rentHomeOwner();
  if (!user || !ownerId) return null;
  const supervisor = user.role === supervisorRole;
  if (!supervisor && !await isRentHomeOperator(user.userId, user.role)) return null;
  return { user, ownerId, supervisor, scope: supervisor ? undefined : user.userId };
}

export function cleaningPropertyScope(ownerId: number, operatorId?: number) {
  return {
    userId: ownerId,
    isPaused: false,
    ...(operatorId !== undefined && operatorId !== ownerId && {
      managers: { some: { managerId: operatorId } },
    }),
  };
}

export function validCleaningDate(date: unknown): date is string {
  return typeof date === "string" && date.length === 10 && !!parseReservationDate(date);
}

export function validManualCleaningId(id: unknown): id is string {
  return typeof id === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
}
