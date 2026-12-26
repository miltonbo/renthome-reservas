import { reconciliableMovementAmounts, segmentReconciliationStatus, type ReconciliationSegmentLike } from "@/lib/finance";

// Use the lodging received when a USD-priced stay was fully settled in BOB.
export function ownerLodgingPaidInBobMinor(reservation: ReconciliationSegmentLike): number | null {
  if (reservation.priceCurrency !== "USD" || !segmentReconciliationStatus(reservation).isSettled) return null;
  const lodging = (reservation.moneyMovements ?? []).filter(({ type }) => type === "lodging" || type === "refund");
  if (lodging.some(({ currency, amountMinor }) => currency !== "BOB" && amountMinor !== 0)) return null;

  const effective = reconciliableMovementAmounts(reservation);
  const total = lodging.reduce((sum, movement) => sum + (effective.get(movement.id) ?? 0), 0);
  return total > 0 ? total : null;
}
