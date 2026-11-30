export type CheckoutStay = { reservationId: number } | { platform: string; uid: string };

export function parseCheckoutStay(value: unknown): CheckoutStay | null {
  if (!value || typeof value !== "object") return null;
  if ("reservationId" in value) {
    const { reservationId } = value;
    return typeof reservationId === "number" && Number.isSafeInteger(reservationId) && reservationId > 0 ? { reservationId } : null;
  }
  if (!("platform" in value) || !("uid" in value)) return null;
  const { platform, uid } = value;
  return typeof platform === "string" && /^[a-z0-9-]{1,50}$/i.test(platform)
    && typeof uid === "string" && uid.length > 0 && uid.length <= 1024 ? { platform: platform.toLowerCase(), uid } : null;
}

export function canConfirmTurnoverCheckout(row: {
  readyAt: unknown; checkoutAt: unknown; scheduled: boolean; departure?: unknown; occupancy?: string;
}) {
  return !row.readyAt && !row.checkoutAt && (Boolean(row.departure) || row.scheduled)
    && row.occupancy !== "staying" && row.occupancy !== "owner-use";
}
