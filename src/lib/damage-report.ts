const damageDayMs = 86_400_000;
export const maxDamageUploadBytes = 18 * 1024 * 1024;
export const damagePaymentOptions = {
  pending: "Pendiente",
  paid: "Pagado por el huésped",
  waived: "No corresponde cobrar",
  absorbed: "Nosotros asumimos el daño",
} as const;
export const damageRepairOptions = {
  pending: "Pendiente",
  repaired: "Reparado",
  waived: "No requiere reparación",
  irreparable: "No se puede reparar",
} as const;
export const damageStatuses = { reported: "Reportado", in_progress: "En curso", resolved: "Resuelto" } as const;

export function damageAge(incidentDate: string, today: string) {
  return Math.max(0, (Date.parse(today) - Date.parse(incidentDate)) / damageDayMs);
}

export function damageExpiry(from: Date) {
  const result = new Date(from);
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + 6);
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

export type DamageReportItem = {
  id: number; propertyId: number; property: { name: string }; incidentDate: string; description: string;
  createdAt: string; updatedAt: string; status: keyof typeof damageStatuses; canEdit: boolean;
  guestName: string | null; channel: string | null;
  reservationId?: number | null; resolvedAt?: string | null;
  paymentStatus?: keyof typeof damagePaymentOptions; repairStatus?: keyof typeof damageRepairOptions;
  siteRepairRequestedAt?: string | null;
  siteRepairCheckoutDate?: string | null;
  siteRepairAssignee?: string | null;
  resolutionNote?: string | null;
  evidence: Array<{ id: string; kind: "photo" | "video"; status: string; expiresAt: string }>;
};

export function damageReportHref(reportId: number) {
  return `/dashboard?view=damage&report=${reportId}`;
}
