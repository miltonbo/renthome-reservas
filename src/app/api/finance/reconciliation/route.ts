import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { loadAdministrationCheckouts } from "@/lib/administration";
import { prisma } from "@/lib/prisma";
import { listAccessiblePropertyIds } from "@/lib/ownership";
import { bookingCommission, bookingCommissionLiability, financialAllocations, movementReceiver, parkingCashPeriod, reconciliableMovementAmounts, segmentReconciliationStatus } from "@/lib/finance";

type Person = "deysi" | "milton";
type Currency = "BOB" | "USD";
const people: Person[] = ["deysi", "milton"];
const currencies: Currency[] = ["BOB", "USD"];

export async function GET(request: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const month = request.nextUrl.searchParams.get("month") || new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return NextResponse.json({ error: "Invalid month" }, { status: 400 });
  }
  const start = new Date(`${month}-01T00:00:00.000Z`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const propertyIds = await listAccessiblePropertyIds(session.userId, session.role);
  const movements = await prisma.moneyMovement.findMany({
    where: { propertyId: { in: propertyIds }, OR: [
      { property: { financialModel: { not: "parking" } }, occurredAt: { gte: start, lt: end } },
      { property: { financialModel: "parking" }, occurredAt: parkingCashPeriod(start, end) },
    ] },
    include: {
      allocations: true,
      property: { select: { id: true, name: true, financialOperator: true, financialModel: true, managementFeeBps: true, managementFixedFeeMinor: true, managementFixedFeeCurrency: true, managementBeneficiary: true, bookingCommissionPayer: true } },
      reservation: { select: { id: true, name: true, platform: true, checkOut: true, totalPrice: true, priceCurrency: true, guaranteeAmount: true, settledManuallyAt: true, moneyMovements: { select: { id: true, type: true, amountMinor: true, currency: true, occurredAt: true } }, bookingOriginalProperty: { select: { id: true, name: true, financialOperator: true, financialModel: true, managementFeeBps: true, managementFixedFeeMinor: true, managementFixedFeeCurrency: true, managementBeneficiary: true, bookingCommissionPayer: true } } } },
    },
    orderBy: { occurredAt: "asc" },
  });
  const effectiveAmounts = new Map<number, number>();
  const eligibleReservationIds = new Set<number>();
  const observations: Array<{ reservationId: number; reservationName: string; reason: "active" | "outstanding" }> = [];
  const seenReservations = new Set<number>();
  for (const movement of movements) {
    const reservation = movement.reservation;
    if (seenReservations.has(reservation.id)) continue;
    seenReservations.add(reservation.id);
    const status = segmentReconciliationStatus(reservation);
    const requiresClosure = movement.property.financialModel !== "parking" && (reservation.platform === "booking" || reservation.platform === "direct");
    const concluded = reservation.checkOut.getTime() < end.getTime();
    const eligible = !requiresClosure || (concluded && status.isSettled);
    if (eligible) eligibleReservationIds.add(reservation.id);
    else observations.push({ reservationId: reservation.id, reservationName: reservation.name, reason: concluded ? "outstanding" : "active" });
    for (const [id, amount] of reconciliableMovementAmounts(reservation)) effectiveAmounts.set(id, amount);
  }
  const eligibleMovements = movements.filter((movement) => eligibleReservationIds.has(movement.reservationId) && (effectiveAmounts.get(movement.id) || 0) !== 0);
  const eligibleBookingSegments = [...new Map(
    eligibleMovements
      .filter((movement) => movement.reservation.platform === "booking")
      .map((movement) => [movement.reservationId, movement]),
  ).values()];
  const commissions = eligibleBookingSegments
    .filter((movement) => (movement.reservation.totalPrice || 0) > 0)
    .map((movement) => {
      const bookingProperty = movement.reservation.bookingOriginalProperty || movement.property;
      return {
        reservationId: movement.reservationId,
        incomeOperator: movement.property.financialOperator as Person,
        liablePerson: bookingCommissionLiability(bookingProperty),
        currency: (movement.reservation.priceCurrency === "USD" ? "USD" : "BOB") as Currency,
        amountMinor: bookingCommission(Math.round((movement.reservation.totalPrice || 0) * 100)),
        reservation: {
          name: movement.reservation.name,
          property: movement.property,
          bookingOriginalProperty: movement.reservation.bookingOriginalProperty,
        },
      };
    });
  const touchedReservationIds = [...new Set(movements.map((movement) => movement.reservationId))];
  const touchedReservations = touchedReservationIds.length ? await prisma.reservation.findMany({
    where: { id: { in: touchedReservationIds } },
    include: { moneyMovements: true },
  }) : [];
  const excess: Record<Currency, number> = { BOB: 0, USD: 0 };
  for (const reservation of touchedReservations) {
    if (!eligibleReservationIds.has(reservation.id)) continue;
    const expected: Record<Currency, number> = { BOB: 0, USD: 0 };
    const paid: Record<Currency, number> = { BOB: 0, USD: 0 };
    const priceCurrency = reservation.priceCurrency as Currency;
    if (currencies.includes(priceCurrency)) expected[priceCurrency] += Math.round((reservation.totalPrice || 0) * 100);
    const effective = reconciliableMovementAmounts(reservation);
    for (const movement of reservation.moneyMovements) {
      const currency = movement.currency as Currency;
      if (currencies.includes(currency)) paid[currency] += effective.get(movement.id) || 0;
    }
    for (const currency of currencies) excess[currency] += Math.max(0, paid[currency] - expected[currency]);
  }

  const blank = () => ({ BOB: 0, USD: 0 });
  const held: Record<Person, Record<Currency, number>> = { deysi: blank(), milton: blank() };
  const entitled: Record<Person, Record<Currency, number>> = { deysi: blank(), milton: blank() };
  const contracts = await prisma.property.findMany({
    where: { id: { in: propertyIds }, financialModel: "owner_fee" },
    select: { id: true, managementBeneficiary: true, managementFixedFeeMinor: true, managementFixedFeeCurrency: true, managementLaundryFeeMinor: true },
  });
  const serviceCheckouts = await loadAdministrationCheckouts(contracts.map(({ id }) => id), start, end);
  const ownerPayable = { deysi: blank(), milton: blank() };
  for (const movement of eligibleMovements) {
    const currency = movement.currency as Currency;
    if (!currencies.includes(currency)) continue;
    const effectiveAmount = effectiveAmounts.get(movement.id) || 0;
    const allocationPolicy = movement.property;
    const policyAllocations = financialAllocations(effectiveAmount, allocationPolicy);
    if (allocationPolicy.financialModel === "owner_fee") {
      const administrator = allocationPolicy.managementBeneficiary === "milton" ? "milton" : "deysi";
      ownerPayable[administrator][currency] += effectiveAmount - policyAllocations.reduce((sum, allocation) => sum + allocation.amountMinor, 0);
    }
    if (movement.paymentMethod === "airbnb") {
      if (movement.property.financialModel === "owner_fee") {
        const receiver: Person = movement.property.managementBeneficiary === "milton" ? "milton" : "deysi";
        held[receiver][currency] += effectiveAmount;
      }
      for (const allocation of policyAllocations) {
        if (movement.property.financialModel !== "owner_fee") held[allocation.person][currency] += allocation.amountMinor;
        entitled[allocation.person][currency] += allocation.amountMinor;
      }
      continue;
    }
    const receiver = movementReceiver(movement.reservation.platform, movement);
    if (receiver) held[receiver][currency] += effectiveAmount;
    for (const allocation of policyAllocations) entitled[allocation.person][currency] += allocation.amountMinor;
  }

  const contractsById = new Map(contracts.map((policy) => [policy.id, policy]));
  for (const checkout of serviceCheckouts) {
    const policy = contractsById.get(checkout.propertyId);
    if (!policy) continue;
    const administrator = policy.managementBeneficiary === "milton" ? "milton" : "deysi";
    const currency = policy.managementFixedFeeCurrency === "USD" ? "USD" : "BOB";
    entitled[administrator][currency] += policy.managementFixedFeeMinor;
    entitled[administrator].BOB += policy.managementLaundryFeeMinor;
    ownerPayable[administrator][currency] -= policy.managementFixedFeeMinor;
    ownerPayable[administrator].BOB -= policy.managementLaundryFeeMinor;
  }

  // Booking commissions are reported separately. They never reduce the gross
  // income entitlement used in the Deysi/Milton reconciliation.
  const commissionReimbursements: Array<{ reservationId: number; reservationName: string; physicalProperty: string; originalProperty: string; from: Person; to: Person; currency: Currency; amountMinor: number }> = [];
  for (const commission of commissions) {
    const currency = commission.currency as Currency;
    const incomeOperator = commission.incomeOperator;
    const liable = commission.liablePerson as Person;
    if (!currencies.includes(currency)) continue;
    if (!people.includes(incomeOperator) || !people.includes(liable) || incomeOperator === liable) continue;
    commissionReimbursements.push({
      reservationId: commission.reservationId,
      reservationName: commission.reservation.name,
      physicalProperty: commission.reservation.property.name,
      originalProperty: commission.reservation.bookingOriginalProperty?.name || commission.reservation.property.name,
      from: incomeOperator,
      to: liable,
      currency,
      amountMinor: commission.amountMinor,
    });
  }

  const transfers: Array<{ from: Person | "owner"; to: Person | "owner"; currency: Currency; amountMinor: number }> = [];
  for (const currency of currencies) {
    let deysiBalance = held.deysi[currency] - entitled.deysi[currency] - ownerPayable.deysi[currency];
    let miltonBalance = held.milton[currency] - entitled.milton[currency] - ownerPayable.milton[currency];
    if (deysiBalance > 0 && miltonBalance < 0) { const amount = Math.min(deysiBalance, -miltonBalance); transfers.push({ from: "deysi", to: "milton", currency, amountMinor: amount }); deysiBalance -= amount; miltonBalance += amount; }
    if (miltonBalance > 0 && deysiBalance < 0) { const amount = Math.min(miltonBalance, -deysiBalance); transfers.push({ from: "milton", to: "deysi", currency, amountMinor: amount }); miltonBalance -= amount; deysiBalance += amount; }
    for (const person of people) {
      const due = ownerPayable[person][currency];
      if (due > 0) transfers.push({ from: person, to: "owner", currency, amountMinor: due });
      if (due < 0) transfers.push({ from: "owner", to: person, currency, amountMinor: -due });
    }
  }
  return NextResponse.json({ month, held, entitled, transfers, commissions, commissionReimbursements, movements, excess, observations });
}
