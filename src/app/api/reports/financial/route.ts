import { NextRequest, NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { getSession } from "@/lib/auth";
import { listAccessiblePropertyIds } from "@/lib/ownership";
import { prisma } from "@/lib/prisma";
import { bookingCommission, bookingCommissionLiability, financialAllocations, movementReceiver, parkingCashPeriod, reconciliableMovementAmounts, segmentReconciliationStatus } from "@/lib/finance";
import { loadAdministrationCheckouts } from "@/lib/administration";
import { groupClosedDateOverrides } from "@/lib/date-overrides";
import { ownerName, ownerReportBasis, ownerReservationAmounts, roundReportMoney } from "@/lib/owner-report";
import { ownerLodgingPaidInBobMinor } from "@/lib/owner-report-lodging";
import { loadOwnerOccupancy } from "@/lib/owner-report-occupancy";
import { rentHomeBuilding } from "@/lib/renthome-buildings";

export const dynamic = "force-dynamic";

type Currency = "BOB" | "USD";
type Person = "deysi" | "milton";
type CommissionParty = Person | "owner";
const currencies: Currency[] = ["BOB", "USD"];
const people: Person[] = ["deysi", "milton"];

const blankCurrency = () => ({ BOB: 0, USD: 0 });
const asCurrency = (value: string): Currency => value === "USD" ? "USD" : "BOB";
const dateKey = (value: Date) => value.toISOString().slice(0, 10);
const nights = (start: Date, end: Date) => Math.max(0, Math.round((end.getTime() - start.getTime()) / 86_400_000));

type FreePeriod = {
  propertyId: number;
  property: string;
  checkIn: string;
  checkOut: string;
  nights: number;
};

type BlockedPeriod = FreePeriod & { reason: string };

/** Returns the unoccupied night ranges inside the selected report period.
 * Check-out is exclusive, matching the reservation model: a stay ending on
 * September 29 leaves the night of September 29 available. */
export function calculateFreePeriods(
  properties: Array<{ id: number; name: string }>,
  reservations: Array<{ propertyId: number; checkIn: Date; checkOut: Date }>,
  from: Date,
  toExclusive: Date,
): FreePeriod[] {
  const result: FreePeriod[] = [];
  for (const property of properties) {
    const occupied = reservations
      .filter((reservation) => reservation.propertyId === property.id)
      .map((reservation) => ({
        start: new Date(Math.max(from.getTime(), reservation.checkIn.getTime())),
        end: new Date(Math.min(toExclusive.getTime(), reservation.checkOut.getTime())),
      }))
      .filter((range) => range.start < range.end)
      .sort((a, b) => a.start.getTime() - b.start.getTime());

    const merged: Array<{ start: Date; end: Date }> = [];
    for (const range of occupied) {
      const previous = merged.at(-1);
      if (!previous || range.start > previous.end) merged.push({ ...range });
      else if (range.end > previous.end) previous.end = range.end;
    }

    let cursor = new Date(from);
    for (const range of merged) {
      if (cursor < range.start) {
        result.push({ propertyId: property.id, property: property.name, checkIn: dateKey(cursor), checkOut: dateKey(range.start), nights: nights(cursor, range.start) });
      }
      if (range.end > cursor) cursor = new Date(range.end);
    }
    if (cursor < toExclusive) {
      result.push({ propertyId: property.id, property: property.name, checkIn: dateKey(cursor), checkOut: dateKey(toExclusive), nights: nights(cursor, toExclusive) });
    }
  }
  return result;
}

export function personToPersonTransfers(
  held: Record<Person, Record<Currency, number>>,
  custodyEntitled: Record<Person, Record<Currency, number>>,
) {
  const transfers: Array<{ from: Person; to: Person; currency: Currency; amountMinor: number }> = [];
  for (const currency of currencies) {
    let deysiBalance = held.deysi[currency] - custodyEntitled.deysi[currency];
    let miltonBalance = held.milton[currency] - custodyEntitled.milton[currency];
    if (deysiBalance > 0 && miltonBalance < 0) {
      const transfer = Math.min(deysiBalance, -miltonBalance);
      transfers.push({ from: "deysi", to: "milton", currency, amountMinor: transfer });
      deysiBalance -= transfer;
      miltonBalance += transfer;
    }
    if (miltonBalance > 0 && deysiBalance < 0) {
      const transfer = Math.min(miltonBalance, -deysiBalance);
      transfers.push({ from: "milton", to: "deysi", currency, amountMinor: transfer });
    }
  }
  return transfers;
}

export function netCommissionReimbursements(
  reimbursements: Array<{ from: CommissionParty; to: CommissionParty; currency: Currency; amountMinor: number }>,
) {
  const transfers: Array<{ from: CommissionParty; to: CommissionParty; currency: Currency; amountMinor: number }> = [];
  for (const currency of currencies) {
    const deysiToMilton = reimbursements.filter((item) => item.from === "deysi" && item.to === "milton" && item.currency === currency).reduce((sum, item) => sum + item.amountMinor, 0);
    const miltonToDeysi = reimbursements.filter((item) => item.from === "milton" && item.to === "deysi" && item.currency === currency).reduce((sum, item) => sum + item.amountMinor, 0);
    const net = deysiToMilton - miltonToDeysi;
    if (net > 0) transfers.push({ from: "deysi", to: "milton", currency, amountMinor: net });
    if (net < 0) transfers.push({ from: "milton", to: "deysi", currency, amountMinor: -net });
    transfers.push(...reimbursements.filter((item) => item.currency === currency && (item.from === "owner" || item.to === "owner")));
  }
  return transfers;
}

/** Financial movements follow the report period of their reservation segment,
 * not the day on which the payment was entered. Otherwise a long Airbnb stay
 * paid at check-in can appear as a zero-income reservation in its checkout
 * month while its money is stranded in the previous month. */
export function financialMovementPeriodWhere(
  propertyIds: number[],
  from: Date,
  toExclusive: Date,
) {
  return {
    reservation: {
      is: {
        propertyId: { in: propertyIds },
        status: "confirmed",
        checkOut: { gte: from, lt: toExclusive },
      },
    },
  };
}

/** Reservation rows use the same checkout-month boundary as their movements.
 * A stay checking out on the first day of the month belongs to that month. */
export function financialReservationPeriodWhere(
  propertyIds: number[],
  from: Date,
  toExclusive: Date,
) {
  return {
    propertyId: { in: propertyIds },
    status: "confirmed",
    checkIn: { lt: toExclusive },
    checkOut: { gte: from },
  };
}

function parsePeriod(request: NextRequest) {
  const now = new Date();
  const defaultFrom = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const defaultEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const fromKey = request.nextUrl.searchParams.get("from") || defaultFrom;
  const toKey = request.nextUrl.searchParams.get("to") || dateKey(defaultEnd);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromKey) || !/^\d{4}-\d{2}-\d{2}$/.test(toKey) || fromKey > toKey) return null;
  return {
    fromKey,
    toKey,
    from: new Date(`${fromKey}T00:00:00.000Z`),
    toExclusive: new Date(new Date(`${toKey}T00:00:00.000Z`).getTime() + 86_400_000),
  };
}

export async function GET(request: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const period = parsePeriod(request);
  if (!period) return NextResponse.json({ error: "Rango de fechas inválido" }, { status: 400 });

  const accessibleIds = await listAccessiblePropertyIds(session.userId, session.role);
  const activeRows = await prisma.property.findMany({ where: { id: { in: accessibleIds }, isPaused: false }, select: { id: true, financialModel: true } });
  const activeIds = activeRows.map((row) => row.id);
  const requestedPropertyId = Number(request.nextUrl.searchParams.get("propertyId") || 0);
  const propertyIds = requestedPropertyId && activeIds.includes(requestedPropertyId) ? [requestedPropertyId] : activeIds;
  if (requestedPropertyId && !propertyIds.includes(requestedPropertyId)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const parkingIds = activeRows.filter((row) => row.financialModel === "parking" && propertyIds.includes(row.id)).map(({ id }) => id);
  const parkingIdSet = new Set(parkingIds);
  const accommodationIds = propertyIds.filter((id) => !parkingIdSet.has(id));
  const parkingPeriod = parkingCashPeriod(period.from, period.toExclusive);

  const [properties, reservations, movements, calendarEvents, dateOverrides] = await Promise.all([
    prisma.property.findMany({ where: { id: { in: propertyIds } }, select: { id: true, name: true, financialOperator: true, financialModel: true, managementFeeBps: true, managementFixedFeeMinor: true, managementLaundryFeeMinor: true, monthlyRentMinor: true, managementFixedFeeCurrency: true, managementBeneficiary: true, bookingCommissionPayer: true }, orderBy: { name: "asc" } }),
    prisma.reservation.findMany({
      where: { OR: [
        financialReservationPeriodWhere(propertyIds, period.from, period.toExclusive),
        { propertyId: { in: parkingIds }, moneyMovements: { some: { occurredAt: parkingPeriod } } },
      ] },
      include: { property: { select: { id: true, name: true, financialOperator: true, bookingCommissionPayer: true } }, bookingOriginalProperty: { select: { id: true, name: true, financialOperator: true, bookingCommissionPayer: true } }, moneyMovements: true, bookingCommission: true },
      orderBy: [{ checkIn: "asc" }, { propertyId: "asc" }],
    }),
    prisma.moneyMovement.findMany({
      where: { OR: [
        financialMovementPeriodWhere(accommodationIds, period.from, period.toExclusive),
        { propertyId: { in: parkingIds }, occurredAt: parkingPeriod },
      ] },
      include: { allocations: true, property: { select: { id: true, name: true, financialOperator: true, financialModel: true, managementFeeBps: true, managementFixedFeeMinor: true, managementFixedFeeCurrency: true, managementBeneficiary: true, bookingCommissionPayer: true } }, reservation: { select: { id: true, name: true, platform: true, checkOut: true, totalPrice: true, priceCurrency: true, guaranteeAmount: true, settledManuallyAt: true, moneyMovements: { select: { id: true, type: true, amountMinor: true, currency: true, occurredAt: true } }, bookingOriginalProperty: { select: { id: true, name: true, financialOperator: true, financialModel: true, managementFeeBps: true, managementFixedFeeMinor: true, managementFixedFeeCurrency: true, managementBeneficiary: true, bookingCommissionPayer: true } } } } },
      orderBy: { occurredAt: "asc" },
    }),
    prisma.calendarEvent.findMany({ where: { propertyId: { in: propertyIds }, platform: { not: "booking" }, startDate: { lt: period.toKey }, endDate: { gt: period.fromKey } } }),
    prisma.dateOverride.findMany({
      where: { propertyId: { in: propertyIds }, type: "closed", date: { gte: period.fromKey, lt: dateKey(period.toExclusive) } },
      orderBy: [{ propertyId: "asc" }, { date: "asc" }],
    }),
  ]);

  // A financial row belongs to the period in which its independent segment
  // checks out. Overlapping segments remain available for occupancy only.
  const parkingMovementIds = new Set(movements.filter((movement) => parkingIdSet.has(movement.propertyId)).map(({ id }) => id));
  const parkingWithMovement = new Set(movements.filter((movement) => parkingIdSet.has(movement.propertyId)).map(({ reservationId }) => reservationId));
  const reportReservations = reservations.filter((reservation) =>
    parkingWithMovement.has(reservation.id) || (
      reservation.status === "confirmed" &&
      reservation.checkOut >= period.from && reservation.checkOut < period.toExclusive
    ),
  );
  const channelTotals: Record<string, { reservations: number; BOB: number; USD: number }> = {};
  for (const reservation of reportReservations) {
    const channel = reservation.platform.toLowerCase();
    channelTotals[channel] ||= { reservations: 0, BOB: 0, USD: 0 };
    channelTotals[channel].reservations += 1;
  }

  const effectiveAmounts = new Map<number, number>();
  const eligibleReservationIds = new Set<number>();
  const observations: Array<{ reservationId: number; reservationName: string; reason: "active" | "outstanding" }> = [];
  const seenReservations = new Set<number>();
  for (const movement of movements) {
    const reservation = movement.reservation;
    if (seenReservations.has(reservation.id)) continue;
    seenReservations.add(reservation.id);
    const status = segmentReconciliationStatus(reservation);
    const requiresClosure = !parkingIdSet.has(movement.propertyId) && (reservation.platform === "booking" || reservation.platform === "direct");
    const concluded = reservation.checkOut.getTime() < period.toExclusive.getTime();
    if (!requiresClosure || (concluded && status.isSettled)) eligibleReservationIds.add(reservation.id);
    else observations.push({ reservationId: reservation.id, reservationName: reservation.name, reason: concluded ? "outstanding" : "active" });
    for (const [id, amount] of reconciliableMovementAmounts(reservation)) effectiveAmounts.set(id, amount);
  }
  // The management totals and the detailed table must describe the same
  // reservations. They include every reconciliable payment attached to a
  // reservation in the report period, even when a Direct/Booking stay still
  // needs attention before it can participate in the final reconciliation.
  const reportMovements = movements.filter((movement) => (effectiveAmounts.get(movement.id) || 0) !== 0);
  for (const movement of reportMovements) {
    const channel = movement.reservation.platform.toLowerCase();
    channelTotals[channel] ||= { reservations: 0, BOB: 0, USD: 0 };
    channelTotals[channel][asCurrency(movement.currency)] += (effectiveAmounts.get(movement.id) || 0) / 100;
  }

  const received: Record<Person, Record<Currency, number>> = { deysi: blankCurrency(), milton: blankCurrency() };
  for (const movement of reportMovements) {
    const currency = asCurrency(movement.currency);
    const effectiveAmount = effectiveAmounts.get(movement.id) || 0;
    if (movement.paymentMethod === "airbnb") {
      if (movement.property.financialModel === "owner_fee") {
        const receiver: Person = movement.property.managementBeneficiary === "milton" ? "milton" : "deysi";
        received[receiver][currency] += effectiveAmount;
      } else {
        for (const allocation of financialAllocations(effectiveAmount, movement.property)) {
          received[allocation.person][currency] += allocation.amountMinor;
        }
      }
    } else {
      const receiver = movementReceiver(movement.reservation.platform, movement);
      if (receiver) received[receiver][currency] += effectiveAmount;
    }
  }

  const eligibleMovements = movements.filter((movement) => eligibleReservationIds.has(movement.reservationId) && (effectiveAmounts.get(movement.id) || 0) !== 0);

  const held: Record<Person, Record<Currency, number>> = { deysi: blankCurrency(), milton: blankCurrency() };
  const entitled: Record<Person, Record<Currency, number>> = { deysi: blankCurrency(), milton: blankCurrency() };
  // Economic entitlement and settlement custody are deliberately separate.
  // Under an owner-fee contract the beneficiary only earns the configured
  // fee, but must receive and safeguard 100% of the collection before paying
  // the owner outside the Deysi/Milton reconciliation.
  const custodyEntitled: Record<Person, Record<Currency, number>> = { deysi: blankCurrency(), milton: blankCurrency() };
  const contracts = properties.filter((property) => property.financialModel === "owner_fee");
  const serviceCheckouts = await loadAdministrationCheckouts(contracts.map(({ id }) => id), period.from, period.toExclusive);
  const checkoutCount = new Map<number, number>();
  for (const checkout of serviceCheckouts) checkoutCount.set(checkout.propertyId, (checkoutCount.get(checkout.propertyId) || 0) + 1);
  for (const movement of eligibleMovements) {
    const currency = asCurrency(movement.currency);
    const effectiveAmount = effectiveAmounts.get(movement.id) || 0;
    const allocationPolicy = movement.property;
    const policyAllocations = financialAllocations(effectiveAmount, allocationPolicy);
    if (allocationPolicy.financialModel === "owner_fee") {
      const custodian: Person = allocationPolicy.managementBeneficiary === "milton" ? "milton" : "deysi";
      custodyEntitled[custodian][currency] += effectiveAmount;
    } else {
      for (const allocation of policyAllocations) custodyEntitled[allocation.person][currency] += allocation.amountMinor;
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
    } else {
      const receiver = movementReceiver(movement.reservation.platform, movement);
      if (receiver) held[receiver][currency] += effectiveAmount;
      for (const allocation of policyAllocations) entitled[allocation.person][currency] += allocation.amountMinor;
    }
  }

  for (const policy of contracts) {
    const count = checkoutCount.get(policy.id) || 0;
    const beneficiary: Person = policy.managementBeneficiary === "milton" ? "milton" : "deysi";
    entitled[beneficiary][asCurrency(policy.managementFixedFeeCurrency)] += count * policy.managementFixedFeeMinor;
    entitled[beneficiary].BOB += count * policy.managementLaundryFeeMinor;
  }

  // Booking commissions have their own reconciliation. They are calculated
  // from the reservation price and never reduce or redistribute the actual
  // income used in the Deysi/Milton reconciliation above.
  const bookingCommissions = reportReservations
    .filter((reservation) => reservation.platform === "booking" && (reservation.totalPrice || 0) > 0)
    .map((reservation) => {
      const physicalPolicy = properties.find((property) => property.id === reservation.propertyId);
      const bookingProperty = reservation.bookingOriginalProperty || reservation.property;
      const commissionResponsible = bookingCommissionLiability(bookingProperty) as CommissionParty;
      const physicalOperator: CommissionParty = physicalPolicy?.financialModel === "owner_fee"
        ? (physicalPolicy.bookingCommissionPayer === "owner" ? "owner" : (physicalPolicy.managementBeneficiary === "milton" ? "milton" : "deysi"))
        : (physicalPolicy?.financialOperator === "deysi" ? "deysi" : "milton");
      const received = blankCurrency();
      const effective = reconciliableMovementAmounts(reservation);
      for (const movement of reservation.moneyMovements) received[asCurrency(movement.currency)] += effective.get(movement.id) || 0;
      const currency = asCurrency(reservation.priceCurrency);
      const reservationAmountMinor = Math.round((reservation.totalPrice || 0) * 100);
      return {
        reservationId: reservation.id,
        reservationName: reservation.name,
        checkIn: dateKey(reservation.checkIn),
        checkOut: dateKey(reservation.checkOut),
        originalProperty: bookingProperty.name,
        physicalProperty: reservation.property.name,
        reassigned: bookingProperty.id !== reservation.property.id,
        physicalOperator,
        commissionResponsible,
        reservationCurrency: currency,
        reservationAmountMinor,
        commissionCurrency: currency,
        commissionAmountMinor: bookingCommission(reservationAmountMinor),
        receivedBOB: received.BOB,
        receivedUSD: received.USD,
      };
    });
  const commissions: Record<CommissionParty, Record<Currency, number>> = { deysi: blankCurrency(), milton: blankCurrency(), owner: blankCurrency() };
  for (const row of bookingCommissions) commissions[row.commissionResponsible][row.commissionCurrency] += row.commissionAmountMinor;
  const commissionReimbursements = bookingCommissions
    .filter((row) => row.physicalOperator !== row.commissionResponsible)
    .map((row) => ({
      reservationId: row.reservationId,
      reservationName: row.reservationName,
      physicalProperty: row.physicalProperty,
      originalProperty: row.originalProperty,
      from: row.physicalOperator,
      to: row.commissionResponsible,
      currency: row.commissionCurrency,
      amountMinor: row.commissionAmountMinor,
    }));
  const commissionTransfers = netCommissionReimbursements(commissionReimbursements);
  const ownerPayable = blankCurrency();
  for (const currency of currencies) ownerPayable[currency] = held.deysi[currency] + held.milton[currency] - entitled.deysi[currency] - entitled.milton[currency];
  const transfers = personToPersonTransfers(held, custodyEntitled);

  const detailedReservations = reportReservations.map((reservation) => {
    const received = blankCurrency();
    const effective = reconciliableMovementAmounts(reservation);
    const isParking = parkingIdSet.has(reservation.propertyId);
    for (const movement of reservation.moneyMovements) {
      if (!isParking || parkingMovementIds.has(movement.id)) received[asCurrency(movement.currency)] += effective.get(movement.id) || 0;
    }
    const paymentStatus = segmentReconciliationStatus(reservation);
    const requiresClosure = !isParking && (reservation.platform === "booking" || reservation.platform === "direct");
    const concludedInRange = reservation.checkOut.getTime() < period.toExclusive.getTime();
    const reconciliationStatus = !requiresClosure || (concludedInRange && paymentStatus.isSettled)
      ? "included"
      : "outstanding";
    return {
      id: reservation.id,
      propertyId: reservation.propertyId,
      property: reservation.property.name,
      guest: reservation.name,
      channel: reservation.platform,
      checkIn: dateKey(reservation.checkIn),
      checkOut: dateKey(reservation.checkOut),
      nights: nights(reservation.checkIn, reservation.checkOut),
      lodgingAmount: reservation.totalPrice || 0,
      lodgingCurrency: asCurrency(reservation.priceCurrency),
      parkingAmount: reservation.parkingTotalPrice || 0,
      parkingCurrency: asCurrency(reservation.parkingCurrency),
      guaranteeAmount: reservation.guaranteeAmount || 0,
      guaranteeCurrency: asCurrency(reservation.guaranteeCurrency),
      receivedBOB: received.BOB,
      receivedUSD: received.USD,
      reconciliationStatus,
      note: reservation.note || "",
    };
  });

  const totalDays = Math.round((period.toExclusive.getTime() - period.from.getTime()) / 86_400_000);
  const performance = properties.map((property) => {
    const occupied = new Set<string>();
    const addRange = (startKey: string, endKey: string) => {
      let cursor = new Date(`${startKey < period.fromKey ? period.fromKey : startKey}T00:00:00.000Z`);
      const end = new Date(`${endKey > dateKey(period.toExclusive) ? dateKey(period.toExclusive) : endKey}T00:00:00.000Z`);
      while (cursor < end) { occupied.add(dateKey(cursor)); cursor = new Date(cursor.getTime() + 86_400_000); }
    };
    for (const reservation of reservations.filter((item) => item.propertyId === property.id && item.status === "confirmed")) addRange(dateKey(reservation.checkIn), dateKey(reservation.checkOut));
    for (const event of calendarEvents.filter((item) => item.propertyId === property.id)) {
      const isBlock = event.platform.toLowerCase() === "airbnb" && /not available|blocked/i.test(event.summary);
      if (!isBlock) addRange(event.startDate, event.endDate);
    }
    const propertyReservations = reservations.filter((item) => item.propertyId === property.id && item.status === "confirmed");
    const avg = (currency: Currency) => {
      const matching = propertyReservations.filter((item) => asCurrency(item.priceCurrency) === currency && (item.totalPrice || 0) > 0);
      const bookedNights = matching.reduce((sum, item) => sum + nights(item.checkIn, item.checkOut), 0);
      return bookedNights ? matching.reduce((sum, item) => sum + (item.totalPrice || 0), 0) / bookedNights : 0;
    };
    return { propertyId: property.id, property: property.name, occupiedNights: occupied.size, freeNights: Math.max(0, totalDays - occupied.size), occupancy: totalDays ? occupied.size / totalDays : 0, averageNightlyBOB: avg("BOB"), averageNightlyUSD: avg("USD") };
  });

  const monthlyMap = new Map<string, { month: string; BOB: number; USD: number }>();
  for (const movement of eligibleMovements) {
    const date = parkingIdSet.has(movement.propertyId) ? new Date(movement.occurredAt.getTime() - 4 * 3_600_000) : movement.occurredAt;
    const month = date.toISOString().slice(0, 7);
    const row = monthlyMap.get(month) || { month, BOB: 0, USD: 0 };
    row[asCurrency(movement.currency)] += (effectiveAmounts.get(movement.id) || 0) / 100;
    monthlyMap.set(month, row);
  }

  const parkingSettlements = properties.filter(({ id }) => parkingIdSet.has(id)).map((property) => {
    const gross = blankCurrency();
    const collected = { deysi: blankCurrency(), milton: blankCurrency() };
    for (const movement of eligibleMovements.filter(({ propertyId }) => propertyId === property.id)) {
      const currency = asCurrency(movement.currency);
      const amount = effectiveAmounts.get(movement.id) || 0;
      gross[currency] += amount;
      const receiver = movementReceiver(movement.reservation.platform, movement);
      if (receiver) collected[receiver][currency] += amount;
    }
    return { propertyId: property.id, property: property.name, beneficiary: property.financialOperator as Person, monthlyRentMinor: property.monthlyRentMinor, gross, collected };
  });
  const operatedProperties = {
    deysi: properties.filter((property) => property.financialModel !== "owner_fee" && property.financialOperator === "deysi").map((property) => property.name),
    milton: properties.filter((property) => property.financialModel !== "owner_fee" && property.financialOperator !== "deysi").map((property) => property.name),
  };
  const ownerFeeProperties = contracts.map((property) => ({ name: property.name, feeBps: property.managementFeeBps, fixedFeeMinor: property.managementFixedFeeMinor, laundryFeeMinor: property.managementLaundryFeeMinor, fixedFeeCurrency: asCurrency(property.managementFixedFeeCurrency), beneficiary: property.managementBeneficiary }));
  const ownerSettlements = contracts.map((property) => {
    const propertyMovements = eligibleMovements.filter((movement) => movement.propertyId === property.id);
    const gross = blankCurrency();
    const management = blankCurrency();
    const payable = blankCurrency();
    for (const movement of propertyMovements) {
      const currency = asCurrency(movement.currency);
      const amount = effectiveAmounts.get(movement.id) || 0;
      gross[currency] += amount;
      management[currency] += financialAllocations(amount, property).reduce((sum, allocation) => sum + allocation.amountMinor, 0);
    }
    const checkoutServices = checkoutCount.get(property.id) || 0;
    management[asCurrency(property.managementFixedFeeCurrency)] += checkoutServices * property.managementFixedFeeMinor;
    management.BOB += checkoutServices * property.managementLaundryFeeMinor;
    for (const currency of currencies) payable[currency] = gross[currency] - management[currency];
    return { propertyId: property.id, property: property.name, gross, management, payable, administrator: property.managementBeneficiary, checkoutServices };
  });
  const propertyNames = new Map(properties.map((property) => [property.id, property.name]));
  const blockedPeriods: BlockedPeriod[] = groupClosedDateOverrides(dateOverrides).map((range) => ({
    propertyId: range.propertyId,
    property: propertyNames.get(range.propertyId) || `Departamento ${range.propertyId}`,
    checkIn: range.startDate,
    checkOut: range.endDate,
    nights: range.nights,
    reason: range.reason,
  }));
  const occupiedRanges = [
    ...reservations.filter((reservation) => reservation.status === "confirmed"),
    ...blockedPeriods.map((period) => ({ propertyId: period.propertyId, checkIn: new Date(`${period.checkIn}T00:00:00.000Z`), checkOut: new Date(`${period.checkOut}T00:00:00.000Z`) })),
  ];
  const freePeriods = calculateFreePeriods(properties, occupiedRanges, period.from, period.toExclusive);
  const data = { period: { from: period.fromKey, to: period.toKey }, policy: { operatedProperties, ownerFeeProperties, miltonShareBps: 8000, deysiAdministrationShareBps: 2000, deysiOwnShareBps: 10000, bookingCommissionBps: 1500 }, channelTotals, received, held, entitled, commissions, bookingCommissions, commissionReimbursements, commissionTransfers, ownerPayable, ownerSettlements, parkingSettlements, transfers, observations, reservations: detailedReservations, blockedPeriods, freePeriods, performance, monthlyIncome: [...monthlyMap.values()] };
  const format = request.nextUrl.searchParams.get("format");
  if (!format) return NextResponse.json(data);

  if (format === "administration" || format === "administration-pdf" || format === "administration-docx") {
    const property = properties.find((item) => item.financialModel === "owner_fee");
    if (!property) return NextResponse.json({ error: "El reporte de administración solo está disponible para propiedades con contrato de administración." }, { status: 400 });
    const exchangeRate = Number(request.nextUrl.searchParams.get("exchangeRate"));
    if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) return NextResponse.json({ error: "Debe ingresar un tipo de cambio válido mayor a cero." }, { status: 400 });
    const propertySlug = property.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const filename = `reporte-administracion-${propertySlug}-${period.fromKey}-${period.toKey}`;
    const propertyCheckouts = serviceCheckouts.filter((checkout) => checkout.propertyId === property.id)
      .map((checkout) => ({ id: checkout.id, date: dateKey(checkout.checkOut) }));
    const propertyReservations = detailedReservations.filter((reservation) => reservation.propertyId === property.id);
    const rates = propertyReservations.length ? await prisma.ownerReportRate.findMany({
      where: { reservationId: { in: propertyReservations.map(({ id }) => id) } },
    }) : [];
    const rateById = new Map(rates.map((rate) => [rate.reservationId, rate]));
    const paidLodgingById = new Map(reportReservations.filter((row) => row.propertyId === property.id)
      .map((row) => [row.id, ownerLodgingPaidInBobMinor(row)]));
    const ownerRows = propertyReservations.map((reservation) => {
      const paidBobMinor = paidLodgingById.get(reservation.id);
      const lodging = paidBobMinor == null ? reservation : { ...reservation, lodgingAmount: paidBobMinor / 100, lodgingCurrency: "BOB" };
      return { ...reservation, ...ownerReportBasis(lodging, rateById.get(reservation.id)) };
    });

    if (format !== "administration") {
      if (!requestedPropertyId) return NextResponse.json({ error: "Selecciona el departamento del propietario." }, { status: 400 });
      const issued = new Intl.DateTimeFormat("en-CA", { timeZone: "America/La_Paz", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      const occupancy = await loadOwnerOccupancy(property.id, period.fromKey, dateKey(period.toExclusive), exchangeRate, issued);
      const serviceFee = roundReportMoney(
        (property.managementFixedFeeMinor * (property.managementFixedFeeCurrency === "USD" ? exchangeRate : 1) + property.managementLaundryFeeMinor) / 100,
      );
      const documentFormat = format === "administration-pdf" ? "pdf" : "docx";
      const { exportOwnerReport } = await import("@/lib/owner-report-export");
      const buffer = await exportOwnerReport({
        ...occupancy,
        property: property.name, building: rentHomeBuilding(property.name), owner: ownerName(property.name),
        from: period.fromKey, to: period.toKey, issued, exchangeRate, serviceFee,
        feeBps: property.managementFeeBps, bookingFeeBps: data.policy.bookingCommissionBps,
        reservations: ownerRows.map((reservation) => ({ ...reservation, included: reservation.reconciliationStatus === "included" })),
        cleanings: propertyCheckouts.map(({ date }) => ({ date, amount: serviceFee })),
        blockedPeriods: blockedPeriods.filter((block) => block.propertyId === property.id),
      }, documentFormat);
      const contentType = documentFormat === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      return new NextResponse(new Uint8Array(buffer), { headers: { "Content-Type": contentType, "Content-Disposition": `attachment; filename="${filename}.${documentFormat}"`, "Cache-Control": "private, no-store" } });
    }
    const reservationRows = ownerRows
      .filter((reservation) => reservation.reconciliationStatus === "included")
      .map((reservation) => ({
        id: reservation.id,
        checkIn: reservation.checkIn,
        checkOut: reservation.checkOut,
        guest: reservation.guest,
        channel: reservation.channel,
        nights: reservation.nights,
        receivedBOB: reservation.receivedBOB,
        receivedUSD: reservation.receivedUSD,
        reason: "",
        blocked: false,
      }));
    const blockedRows = blockedPeriods
      .filter((period) => period.propertyId === property.id)
      .map((period, index) => ({
        id: -(index + 1),
        checkIn: period.checkIn,
        checkOut: period.checkOut,
        guest: "Noches bloqueadas",
        channel: "manual_block",
        nights: period.nights,
        receivedBOB: 0,
        receivedUSD: 0,
        reason: period.reason,
        blocked: true,
      }));
    const rows = [...reservationRows, ...blockedRows].sort((a, b) => a.checkIn.localeCompare(b.checkIn) || a.checkOut.localeCompare(b.checkOut));
    const workbook = buildAdministrationWorkbook({
      period: data.period,
      property: property.name,
      feeBps: property.managementFeeBps,
      bookingCommissionBps: data.policy.bookingCommissionBps,
      cleaningFeeBOB: property.managementFixedFeeCurrency === "BOB" ? property.managementFixedFeeMinor / 100 : 0,
      exchangeRate,
      rows,
      administrator: property.managementBeneficiary,
      usesDeclaredRates: ownerRows.some(({ declared }) => declared),
      cleaningFeeUSD: property.managementFixedFeeCurrency === "USD" ? property.managementFixedFeeMinor / 100 : 0,
      laundryFeeBOB: property.managementLaundryFeeMinor / 100,
      checkouts: propertyCheckouts,
    });
    const buffer = await workbook.xlsx.writeBuffer();
    return new NextResponse(Buffer.from(buffer), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${filename}.xlsx"`, "Cache-Control": "no-store" } });
  }

  if (format === "booking-commissions") {
    const workbook = buildBookingCommissionWorkbook(data);
    const buffer = await workbook.xlsx.writeBuffer();
    return new NextResponse(Buffer.from(buffer), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="comisiones-booking-${period.fromKey}-${period.toKey}.xlsx"`, "Cache-Control": "no-store" } });
  }

  if (format !== "xlsx") return NextResponse.json({ error: "Formato de reporte no reconocido" }, { status: 400 });

  const workbook = buildFinancialWorkbook(data, eligibleMovements.map((movement) => ({
    date: movement.occurredAt,
    property: movement.property.name,
    guest: movement.reservation.name,
    channel: movement.reservation.platform,
    type: movement.type,
    method: movement.paymentMethod,
    currency: asCurrency(movement.currency),
    amount: (effectiveAmounts.get(movement.id) || 0) / 100,
    receivedBy: movementReceiver(movement.reservation.platform, movement) || "Distribución Airbnb",
    note: movement.note || "",
  })));
  const buffer = await workbook.xlsx.writeBuffer();
  return new NextResponse(Buffer.from(buffer), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="informe-deptosbo-${period.fromKey}-${period.toKey}.xlsx"`, "Cache-Control": "no-store" } });
}

type FinancialWorkbookData = {
  period: { from: string; to: string };
  policy: {
    operatedProperties: Record<Person, string[]>;
  };
  channelTotals: Record<string, { reservations: number; BOB: number; USD: number }>;
  received: Record<Person, Record<Currency, number>>;
  held: Record<Person, Record<Currency, number>>;
  entitled: Record<Person, Record<Currency, number>>;
  commissions: Record<Person | "owner", Record<Currency, number>>;
  parkingSettlements?: Array<{ propertyId: number; property: string; beneficiary: Person; monthlyRentMinor: number; gross: Record<Currency, number>; collected: Record<Person, Record<Currency, number>> }>;
  ownerSettlements: Array<{
    property: string;
    administrator?: string;
    checkoutServices?: number;
    gross: Record<Currency, number>;
    management: Record<Currency, number>;
    payable: Record<Currency, number>;
  }>;
  transfers: Array<{ from: string; to: string; currency: Currency; amountMinor: number }>;
  bookingCommissions: Array<{
    reservationId: number;
    reservationName: string;
    checkIn: string;
    checkOut: string;
    originalProperty: string;
    physicalProperty: string;
    reassigned: boolean;
    physicalOperator: CommissionParty;
    commissionResponsible: CommissionParty;
    reservationCurrency: Currency;
    reservationAmountMinor: number;
    commissionCurrency: Currency;
    commissionAmountMinor: number;
    receivedBOB: number;
    receivedUSD: number;
  }>;
  commissionTransfers: Array<{ from: CommissionParty; to: CommissionParty; currency: Currency; amountMinor: number }>;
  reservations: Array<{
    id: number;
    propertyId?: number;
    property: string;
    guest: string;
    channel: string;
    checkIn: string;
    checkOut: string;
    nights: number;
    receivedBOB: number;
    receivedUSD: number;
  }>;
  blockedPeriods: BlockedPeriod[];
  freePeriods: FreePeriod[];
  performance: Array<{
    property: string;
    occupiedNights: number;
    freeNights: number;
    occupancy: number;
    averageNightlyBOB: number;
    averageNightlyUSD: number;
  }>;
};

type FinancialMovementExport = {
  date: Date;
  property: string;
  guest: string;
  channel: string;
  type: string;
  method: string;
  currency: string;
  amount: number;
  receivedBy: string;
  note: string | null;
};

function addBookingCommissionWorksheet(workbook: ExcelJS.Workbook, data: FinancialWorkbookData) {
  const sheet = workbook.addWorksheet("Comisiones Booking");
  const navy = "10252E", teal = "13B8A6", orange = "F28C28", pale = "F4F8F8", line = "D7E2E5";
  const solid = (color: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb: `FF${color}` } });
  const party = (value: CommissionParty) => value === "deysi" ? "Deysi" : value === "milton" ? "Milton" : "Propietario";
  sheet.views = [{ state: "frozen", ySplit: 10, showGridLines: false }];
  sheet.getCell("A1").value = "CONCILIACIÓN DE COMISIONES BOOKING";
  sheet.getCell("A1").font = { bold: true, size: 16, color: { argb: "FF172B34" } };
  sheet.getCell("A2").value = `Período: ${data.period.from} al ${data.period.to}`;
  sheet.getCell("A2").font = { italic: true, color: { argb: "FF60747D" } };
  sheet.getCell("A3").value = "La comisión es 15% del monto de la reserva. Los ingresos recibidos son informativos y no modifican esta comisión.";
  sheet.getCell("A3").font = { italic: true, color: { argb: "FF60747D" } };
  sheet.mergeCells("A3:O3");
  const bookingInBOB = data.bookingCommissions.filter((item) => item.reservationCurrency === "BOB").length;
  if (bookingInBOB) {
    sheet.getCell("A4").value = `${bookingInBOB} reserva(s) Booking está(n) registrada(s) en Bs. Se mantienen en Bs porque la reserva no tiene un tipo de cambio de comisión asociado.`;
    sheet.getCell("A4").font = { italic: true, color: { argb: "FFB45309" } };
    sheet.mergeCells("A4:O4");
  }

  sheet.getRow(5).values = ["Responsable", "Comisión Bs", "Comisión USD"];
  const parties: CommissionParty[] = ["deysi", "milton", "owner"];
  parties.forEach((item, index) => {
    sheet.getRow(6 + index).values = [party(item), data.commissions[item].BOB / 100, data.commissions[item].USD / 100];
  });
  for (let column = 1; column <= 3; column += 1) {
    const cell = sheet.getRow(5).getCell(column);
    cell.fill = solid(navy); cell.font = { bold: true, color: { argb: "FFFFFFFF" } }; cell.alignment = { horizontal: "center" };
  }
  sheet.getColumn(2).numFmt = '"Bs" #,##0.00';
  sheet.getColumn(3).numFmt = '"USD" #,##0.00';

  const headerRow = 10;
  const headers = ["ID", "Huésped", "Ingreso", "Salida", "Departamento Booking", "Departamento físico", "Reasignada", "Operador físico", "Responsable comisión", "Moneda reserva", "Monto reserva", "Ingreso Bs", "Ingreso USD", "Moneda comisión", "Comisión 15%"];
  sheet.getRow(headerRow).values = headers;
  headers.forEach((_, index) => {
    const cell = sheet.getRow(headerRow).getCell(index + 1);
    cell.fill = solid(teal); cell.font = { bold: true, color: { argb: "FFFFFFFF" } }; cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = { bottom: { style: "medium", color: { argb: `FF${orange}` } } };
  });
  sheet.getRow(headerRow).height = 32;
  for (const item of data.bookingCommissions) {
    sheet.addRow([
      item.reservationId, item.reservationName, new Date(`${item.checkIn}T12:00:00Z`), new Date(`${item.checkOut}T12:00:00Z`),
      item.originalProperty, item.physicalProperty, item.reassigned ? "Sí" : "No", party(item.physicalOperator), party(item.commissionResponsible),
      item.reservationCurrency, item.reservationAmountMinor / 100, item.receivedBOB / 100, item.receivedUSD / 100,
      item.commissionCurrency, item.commissionAmountMinor / 100,
    ]);
  }
  const dataStart = headerRow + 1;
  const dataEnd = Math.max(dataStart, sheet.rowCount);
  if (!data.bookingCommissions.length) sheet.getRow(dataStart).values = [null, "Sin reservas Booking en el período"];
  for (let rowNumber = dataStart; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    if ((rowNumber - dataStart) % 2 === 1) for (let column = 1; column <= headers.length; column += 1) row.getCell(column).fill = solid(pale);
    row.eachCell({ includeEmpty: true }, (cell, column) => {
      if (column <= headers.length) { cell.alignment = { vertical: "middle" }; cell.border = { bottom: { style: "thin", color: { argb: `FF${line}` } } }; }
    });
  }
  for (const column of [3, 4]) sheet.getColumn(column).numFmt = "yyyy-mm-dd";
  sheet.getColumn(11).numFmt = "#,##0.00";
  sheet.getColumn(12).numFmt = '"Bs" #,##0.00';
  sheet.getColumn(13).numFmt = '"USD" #,##0.00';
  sheet.getColumn(15).numFmt = "#,##0.00";
  [10, 28, 14, 14, 25, 25, 13, 18, 22, 15, 17, 17, 17, 17, 17].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
  sheet.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: headerRow, column: headers.length } };

  let summaryRow = Math.max(dataEnd + 3, 13);
  sheet.getRow(summaryRow).values = ["CONCILIACIÓN RESULTANTE DE COMISIONES"];
  for (let column = 1; column <= 5; column += 1) { const cell = sheet.getRow(summaryRow).getCell(column); cell.fill = solid(navy); cell.font = { bold: true, color: { argb: "FFFFFFFF" } }; }
  summaryRow += 1;
  sheet.getRow(summaryRow).values = ["De", "Para", "Moneda", "Monto"];
  for (let column = 1; column <= 4; column += 1) { const cell = sheet.getRow(summaryRow).getCell(column); cell.fill = solid(teal); cell.font = { bold: true, color: { argb: "FFFFFFFF" } }; cell.alignment = { horizontal: "center" }; }
  if (data.commissionTransfers.length) {
    for (const transfer of data.commissionTransfers) sheet.addRow([party(transfer.from), party(transfer.to), transfer.currency, transfer.amountMinor / 100]);
  } else sheet.addRow(["Sin transferencias pendientes", null, null, 0]);
  sheet.getColumn(4).numFmt = "#,##0.00";
  sheet.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.25, right: 0.25, top: 0.4, bottom: 0.4, header: 0.15, footer: 0.15 } };
  return sheet;
}

export function buildBookingCommissionWorkbook(data: FinancialWorkbookData) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "DeptosBO";
  workbook.created = new Date();
  addBookingCommissionWorksheet(workbook, data);
  return workbook;
}

export function buildFinancialWorkbook(data: FinancialWorkbookData, movements: FinancialMovementExport[]) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "DeptosBO";
  workbook.created = new Date();
  const orange = "F28C28", navy = "10252E", teal = "13B8A6", pale = "F4F8F8", line = "D7E2E5", dark = "172B34";
  const fill = (color: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb: `FF${color}` } });
  const setSection = (sheet: ExcelJS.Worksheet, rowNumber: number, title: string, lastColumn: number) => {
    const range = sheet.getRow(rowNumber);
    range.getCell(1).value = title;
    for (let column = 1; column <= lastColumn; column += 1) {
      const cell = range.getCell(column);
      cell.fill = fill(navy);
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.alignment = { vertical: "middle" };
    }
    range.height = 23;
  };
  const setHeader = (sheet: ExcelJS.Worksheet, rowNumber: number, headers: string[]) => {
    const row = sheet.getRow(rowNumber);
    headers.forEach((header, index) => {
      const cell = row.getCell(index + 1);
      cell.value = header;
      cell.fill = fill(teal);
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
      cell.border = { bottom: { style: "medium", color: { argb: `FF${orange}` } } };
    });
    row.height = 30;
  };
  const stripeRows = (sheet: ExcelJS.Worksheet, start: number, end: number, lastColumn: number) => {
    for (let rowNumber = start; rowNumber <= end; rowNumber += 1) {
      const row = sheet.getRow(rowNumber);
      if ((rowNumber - start) % 2 === 1) {
        for (let column = 1; column <= lastColumn; column += 1) row.getCell(column).fill = fill(pale);
      }
      row.height = 21;
      row.eachCell({ includeEmpty: true }, (cell, column) => {
        if (column <= lastColumn) {
          cell.alignment = { vertical: "middle" };
          cell.border = { bottom: { style: "thin", color: { argb: `FF${line}` } } };
        }
      });
    }
  };
  const formatRange = (sheet: ExcelJS.Worksheet, start: number, end: number, columns: number[], numFmt: string) => {
    for (let rowNumber = start; rowNumber <= end; rowNumber += 1) {
      for (const column of columns) sheet.getRow(rowNumber).getCell(column).numFmt = numFmt;
    }
  };
  const addTopBorder = (row: ExcelJS.Row, lastColumn: number) => {
    for (let column = 1; column <= lastColumn; column += 1) {
      row.getCell(column).border = { top: { style: "medium", color: { argb: `FF${teal}` } } };
    }
  };
  const styleDataSheet = (sheet: ExcelJS.Worksheet, widths: number[]) => {
    sheet.views = [{ state: "frozen", ySplit: 1, showGridLines: false }];
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: widths.length } };
    setHeader(sheet, 1, widths.map((_, index) => String(sheet.getRow(1).getCell(index + 1).value ?? "")));
    stripeRows(sheet, 2, sheet.rowCount, widths.length);
    widths.forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
    sheet.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.25, right: 0.25, top: 0.4, bottom: 0.4, header: 0.15, footer: 0.15 } };
  };

  const management = workbook.addWorksheet("Gerencial", { views: [{ showGridLines: false }] });
  management.properties.defaultRowHeight = 20;
  [24, 34, 17, 17, 17, 17, 17, 17, 19, 19].forEach((width, index) => { management.getColumn(index + 1).width = width; });
  management.getCell("A1").value = "REPORTE GERENCIAL";
  management.getCell("A1").font = { bold: true, size: 16, color: { argb: `FF${dark}` } };
  management.getCell("A2").value = `Período: ${data.period.from} al ${data.period.to}`;
  management.getCell("A2").font = { italic: true, color: { argb: "FF60747D" } };

  let managementRow = 4;
  setSection(management, managementRow, "MONTOS RECIBIDOS", 10);
  managementRow += 1;
  setHeader(management, managementRow, ["Responsable", "Recibido Bs", "Participación Bs", "Recibido USD", "Participación USD"]);
  const receivedBOB = (data.received.deysi.BOB + data.received.milton.BOB) / 100;
  const receivedUSD = (data.received.deysi.USD + data.received.milton.USD) / 100;
  const receivedStart = managementRow + 1;
  for (const person of people) {
    const row = management.getRow(++managementRow);
    const label = person === "deysi" ? "Deysi" : "Milton";
    const bob = data.received[person].BOB / 100;
    const usd = data.received[person].USD / 100;
    row.values = [label, bob, receivedBOB ? bob / receivedBOB : 0, usd, receivedUSD ? usd / receivedUSD : 0];
  }
  const receivedTotalRow = management.getRow(++managementRow);
  receivedTotalRow.values = ["Total recibido", receivedBOB, receivedBOB ? 1 : 0, receivedUSD, receivedUSD ? 1 : 0];
  receivedTotalRow.font = { bold: true };
  addTopBorder(receivedTotalRow, 5);
  stripeRows(management, receivedStart, managementRow - 1, 5);
  formatRange(management, receivedStart, managementRow, [2], '"Bs" #,##0.00');
  formatRange(management, receivedStart, managementRow, [3, 5], "0.0%");
  formatRange(management, receivedStart, managementRow, [4], '"USD" #,##0.00');

  managementRow += 2;
  setSection(management, managementRow, "RESERVAS POR CANAL", 10);
  managementRow += 1;
  setHeader(management, managementRow, ["Canal", "Reservas", "Total recibido Bs", "Total recibido USD"]);
  const channelStart = managementRow + 1;
  const channelLabels: Record<string, string> = { airbnb: "Airbnb", booking: "Booking.com", direct: "Directo", vrbo: "Vrbo" };
  let channelReservations = 0, channelBOB = 0, channelUSD = 0;
  for (const [channel, values] of Object.entries(data.channelTotals)) {
    management.getRow(++managementRow).values = [channelLabels[channel] || channel, values.reservations, values.BOB, values.USD];
    channelReservations += values.reservations; channelBOB += values.BOB; channelUSD += values.USD;
  }
  const channelTotalRow = management.getRow(++managementRow);
  channelTotalRow.values = ["Total", channelReservations, channelBOB, channelUSD];
  channelTotalRow.font = { bold: true };
  addTopBorder(channelTotalRow, 4);
  stripeRows(management, channelStart, managementRow - 1, 4);
  formatRange(management, channelStart, managementRow, [3], '"Bs" #,##0.00');
  formatRange(management, channelStart, managementRow, [4], '"USD" #,##0.00');

  managementRow += 2;
  setSection(management, managementRow, "CONCILIACIÓN DEYSI Y MILTON", 10);
  managementRow += 1;
  setHeader(management, managementRow, ["Responsable", "Departamentos operados", "Recibido Bs", "Le corresponde Bs", "Diferencia Bs", "Recibido USD", "Le corresponde USD", "Diferencia USD"]);
  const reconciliationStart = managementRow + 1;
  for (const person of people) {
    const heldBOB = data.held[person].BOB / 100, entitledBOB = data.entitled[person].BOB / 100;
    const heldUSD = data.held[person].USD / 100, entitledUSD = data.entitled[person].USD / 100;
    management.getRow(++managementRow).values = [
      person === "deysi" ? "Deysi" : "Milton",
      data.policy.operatedProperties[person].join(", ") || "Ninguno en este alcance",
      heldBOB, entitledBOB, heldBOB - entitledBOB,
      heldUSD, entitledUSD, heldUSD - entitledUSD,
    ];
  }
  stripeRows(management, reconciliationStart, managementRow, 8);
  formatRange(management, reconciliationStart, managementRow, [3, 4, 5], '"Bs" #,##0.00;[Red]("Bs" #,##0.00);-');
  formatRange(management, reconciliationStart, managementRow, [6, 7, 8], '"USD" #,##0.00;[Red]("USD" #,##0.00);-');

  managementRow += 2;
  setSection(management, managementRow, "CONCILIACIÓN RESULTANTE ENTRE DEYSI Y MILTON", 10);
  managementRow += 1;
  setHeader(management, managementRow, ["De", "Para", "Moneda", "Monto"]);
  const transferStart = managementRow + 1;
  if (data.transfers.length) {
    for (const transfer of data.transfers) management.getRow(++managementRow).values = [transfer.from === "deysi" ? "Deysi" : "Milton", transfer.to === "deysi" ? "Deysi" : "Milton", transfer.currency, transfer.amountMinor / 100];
  } else management.getRow(++managementRow).values = ["Sin transferencias pendientes", null, null, 0];
  stripeRows(management, transferStart, managementRow, 4);
  formatRange(management, transferStart, managementRow, [4], "#,##0.00");

  if ((data.ownerSettlements || []).length) {
    managementRow += 2;
    setSection(management, managementRow, "CONTRATOS CON PROPIETARIO", 10);
    managementRow += 1;
    setHeader(management, managementRow, ["Departamento", "Cobrado Bs", "Cobrado USD", "Administración Bs", "Administración USD", "Pago propietario Bs", "Pago propietario USD", "Administrador", "Limpiezas"]);
    const ownerStart = managementRow + 1;
    for (const settlement of data.ownerSettlements) management.getRow(++managementRow).values = [
      settlement.property,
      settlement.gross.BOB / 100, settlement.gross.USD / 100,
      settlement.management.BOB / 100, settlement.management.USD / 100,
      settlement.payable.BOB / 100, settlement.payable.USD / 100,
      settlement.administrator === "milton" ? "Milton" : settlement.administrator === "deysi" ? "Deysi" : "", settlement.checkoutServices,
    ];
    stripeRows(management, ownerStart, managementRow, 9);
    formatRange(management, ownerStart, managementRow, [2, 4, 6], '"Bs" #,##0.00');
    formatRange(management, ownerStart, managementRow, [3, 5, 7], '"USD" #,##0.00');
  }
  if (data.parkingSettlements?.length) {
    managementRow += 2;
    setSection(management, managementRow, "CONCILIACIÓN DE PARQUEOS POR FECHA DE COBRO", 10);
    setHeader(management, ++managementRow, ["Parqueo", "Beneficiario", "Deysi Bs", "Milton Bs", "Total Bs", "Deysi USD", "Milton USD", "Total USD", "Alquiler mensual Bs"]);
    const parkingStart = managementRow + 1;
    for (const row of data.parkingSettlements) {
      management.getRow(++managementRow).values = [
        row.property, row.beneficiary === "deysi" ? "Deysi" : "Milton",
        row.collected.deysi.BOB / 100, row.collected.milton.BOB / 100, row.gross.BOB / 100,
        row.collected.deysi.USD / 100, row.collected.milton.USD / 100, row.gross.USD / 100,
        row.monthlyRentMinor / 100,
      ];
    }
    stripeRows(management, parkingStart, managementRow, 9);
    formatRange(management, parkingStart, managementRow, [3, 4, 5, 9], '"Bs" #,##0.00');
    formatRange(management, parkingStart, managementRow, [6, 7, 8], '"USD" #,##0.00');
  }
  management.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.25, right: 0.25, top: 0.4, bottom: 0.4, header: 0.15, footer: 0.15 } };
  management.views = [{ state: "frozen", ySplit: 3, showGridLines: false }];

  const detail = workbook.addWorksheet("Reservas");
  const detailHeaders = ["ID", "Departamento", "Huésped / estado", "Canal", "Ingreso", "Salida", "Noches", "Ingreso conciliable Bs", "Ingreso conciliable USD", "Motivo del bloqueo"];
  detail.columns = detailHeaders.map((header) => ({ header, key: header }));
  const reservationRows = (data.reservations || []).map((item) => ({
    sortProperty: item.property, sortDate: item.checkIn, free: false, blocked: false,
    values: [item.id, item.property, item.guest, channelLabels[item.channel] || item.channel, new Date(`${item.checkIn}T12:00:00Z`), new Date(`${item.checkOut}T12:00:00Z`), item.nights, item.receivedBOB / 100, item.receivedUSD / 100, null],
  }));
  const freeRows = (data.freePeriods || []).map((item: FreePeriod) => ({
    sortProperty: item.property, sortDate: item.checkIn, free: true, blocked: false,
    values: [null, item.property, "Sin reserva / fechas no ocupadas", "Libre", new Date(`${item.checkIn}T12:00:00Z`), new Date(`${item.checkOut}T12:00:00Z`), item.nights, 0, 0, null],
  }));
  const blockedRows = (data.blockedPeriods || []).map((item) => ({
    sortProperty: item.property, sortDate: item.checkIn, free: false, blocked: true,
    values: [null, item.property, "Noches bloqueadas", "Bloqueo manual", new Date(`${item.checkIn}T12:00:00Z`), new Date(`${item.checkOut}T12:00:00Z`), item.nights, 0, 0, item.reason],
  }));
  const detailRows = [...reservationRows, ...blockedRows, ...freeRows].sort((a, b) => a.sortProperty.localeCompare(b.sortProperty, "es") || a.sortDate.localeCompare(b.sortDate));
  for (const item of detailRows) {
    const row = detail.addRow(item.values);
    if (item.free) {
      row.getCell(3).font = { italic: true, color: { argb: "FF60747D" } };
      row.getCell(4).font = { italic: true, color: { argb: "FF60747D" } };
    }
    if (item.blocked) {
      row.getCell(3).font = { bold: true, color: { argb: "FFBE3653" } };
      row.getCell(4).font = { bold: true, color: { argb: "FFBE3653" } };
      row.getCell(10).alignment = { vertical: "middle", wrapText: true };
    }
  }
  styleDataSheet(detail, [10, 25, 31, 18, 14, 14, 10, 22, 22, 34]);
  detail.getColumn(5).numFmt = "yyyy-mm-dd"; detail.getColumn(6).numFmt = "yyyy-mm-dd";
  detail.getColumn(8).numFmt = '"Bs" #,##0.00';
  detail.getColumn(9).numFmt = '"USD" #,##0.00';

  const performance = workbook.addWorksheet("Rendimiento");
  performance.columns = ["Departamento", "Noches ocupadas", "Noches libres", "Ocupación", "Promedio noche Bs", "Promedio noche USD"].map((header) => ({ header, key: header }));
  for (const item of data.performance) performance.addRow([item.property, item.occupiedNights, item.freeNights, item.occupancy, item.averageNightlyBOB, item.averageNightlyUSD]);
  styleDataSheet(performance, [28, 18, 16, 14, 21, 22]); performance.getColumn(4).numFmt = "0.0%"; performance.getColumn(5).numFmt = '"Bs" #,##0.00'; performance.getColumn(6).numFmt = '"USD" #,##0.00';

  const movementSheet = workbook.addWorksheet("Movimientos");
  movementSheet.columns = ["Fecha", "Departamento", "Huésped", "Canal", "Concepto", "Método", "Moneda", "Monto", "Recibido por", "Nota"].map((header) => ({ header, key: header }));
  movements.forEach((item) => movementSheet.addRow([item.date, item.property, item.guest, item.channel, item.type, item.method, item.currency, item.amount, item.receivedBy, item.note || null]));
  styleDataSheet(movementSheet, [19, 26, 26, 14, 18, 17, 12, 16, 18, 34]); movementSheet.getColumn(1).numFmt = "yyyy-mm-dd hh:mm"; movementSheet.getColumn(8).numFmt = "#,##0.00";
  addBookingCommissionWorksheet(workbook, data);
  return workbook;
}

type AdministrationWorkbookData = {
  period: { from: string; to: string };
  property: string;
  feeBps: number;
  bookingCommissionBps: number;
  cleaningFeeBOB: number;
  cleaningFeeUSD?: number;
  laundryFeeBOB?: number;
  administrator?: string;
  usesDeclaredRates?: boolean;
  checkouts?: Array<{ id: number; date: string }>;
  exchangeRate: number;
  rows: Array<{
    id: number;
    checkIn: string;
    checkOut: string;
    guest: string;
    channel: string;
    nights: number;
    receivedBOB: number;
    receivedUSD: number;
    reason?: string;
    blocked?: boolean;
  }>;
};

export function buildAdministrationWorkbook(data: AdministrationWorkbookData) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "DeptosBO";
  workbook.created = new Date();
  workbook.calcProperties.fullCalcOnLoad = true;

  const sheet = workbook.addWorksheet("Administración", {
    views: [{ state: "frozen", ySplit: 6, showGridLines: false }],
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.25, right: 0.25, top: 0.4, bottom: 0.4, header: 0.15, footer: 0.15 } },
  });
  sheet.properties.defaultRowHeight = 20;
  sheet.columns = [
    { key: "dates", width: 21 },
    { key: "guest", width: 28 },
    { key: "channel", width: 14 },
    { key: "nights", width: 12 },
    { key: "paymentUSD", width: 14 },
    { key: "paymentBOB", width: 17 },
    { key: "bookingCommissionBOB", width: 18 },
    { key: "netBookingIncomeBOB", width: 18 },
    { key: "managementCommissionBOB", width: 22 },
    { key: "cleaningBOB", width: 14 },
    { key: "ownerBOB", width: 19 },
    { key: "reason", width: 31 },
    { key: "sourceBOB", width: 2, hidden: true },
    { key: "checkoutService", width: 2, hidden: true },
  ];

  const navy = "10252E";
  const teal = "13B8A6";
  const orange = "F28C28";
  const pale = "F4F8F8";
  const line = "CBD9DC";
  const dark = "172B34";
  const title = `REPORTE DE ADMINISTRACIÓN · ${data.property.toUpperCase()}`;
  sheet.mergeCells("A2:L2");
  sheet.getCell("A2").value = title;
  sheet.getCell("A2").font = { name: "Arial", size: 15, bold: true, color: { argb: `FF${navy}` } };
  sheet.getCell("A2").alignment = { vertical: "middle", horizontal: "left" };
  sheet.getRow(2).height = 26;
  sheet.mergeCells("A3:L3");
  const administrator = data.administrator === "milton" ? "Milton" : data.administrator === "deysi" ? "Deysi" : "";
  const formatRate = (value: number) => value.toLocaleString("es-BO", { maximumFractionDigits: 2 });
  const cleaningRate = data.cleaningFeeUSD ? `USD ${formatRate(data.cleaningFeeUSD)}` : `Bs ${formatRate(data.cleaningFeeBOB)}`;
  const serviceTerms = administrator ? ` · Administrador: ${administrator} · Limpieza: ${cleaningRate} · Lavandería adicional: Bs ${formatRate(data.laundryFeeBOB ?? 0)}` : "";
  sheet.getCell("A3").value = `Período: ${data.period.from} al ${data.period.to}${serviceTerms}`;
  sheet.getCell("A3").font = { name: "Arial", size: 10, italic: true, color: { argb: "FF647780" } };
  sheet.getCell("A4").value = "Tipo de cambio USD/BOB";
  sheet.getCell("B4").value = data.exchangeRate;
  sheet.getCell("B4").numFmt = '"Bs" 0.0000';
  sheet.mergeCells("C4:D4");
  sheet.getCell("C4").value = "Comisión de administración";
  sheet.getCell("E4").value = data.feeBps / 10000;
  sheet.getCell("E4").numFmt = "0.0%";
  sheet.getCell("G4").value = "Comisión Booking";
  sheet.getCell("H4").value = data.bookingCommissionBps / 10000;
  sheet.getCell("H4").numFmt = "0.0%";
  sheet.mergeCells("I4:J4");
  sheet.getCell("I4").value = "Servicios por salida final";
  const fixedServiceBOB = Math.round((data.cleaningFeeBOB + (data.laundryFeeBOB ?? 0) + (data.cleaningFeeUSD ?? 0) * data.exchangeRate) * 100) / 100;
  sheet.getCell("K4").value = data.cleaningFeeUSD
    ? { formula: `ROUND(${data.cleaningFeeBOB + (data.laundryFeeBOB ?? 0)}+${data.cleaningFeeUSD}*$B$4,2)`, result: fixedServiceBOB }
    : fixedServiceBOB;
  sheet.getCell("K4").numFmt = '"Bs" #,##0.00';
  sheet.getRow(4).height = 34;
  for (const address of ["A4", "B4", "C4", "E4", "G4", "H4", "I4", "K4"]) {
    const cell = sheet.getCell(address);
    const isLabel = ["A4", "C4", "G4", "I4"].includes(address);
    cell.font = { name: "Arial", size: 10, bold: isLabel, color: { argb: `FF${dark}` } };
    cell.alignment = { vertical: "middle", horizontal: isLabel ? "left" : "center", wrapText: isLabel };
  }
  sheet.mergeCells("A5:L5");
  sheet.getCell("A5").value = data.usesDeclaredRates
    ? "La base usa la tarifa declarada cuando está registrada y los cobros en los demás casos. La comisión de Booking se descuenta antes de la administración."
    : "Los cobros en USD se convierten al tipo de cambio indicado. En Booking se descuenta primero el 15% del pago recibido; la comisión de administración se calcula sobre ese ingreso neto.";
  sheet.getCell("A5").font = { name: "Arial", size: 9, italic: true, color: { argb: "FF647780" } };
  sheet.getCell("A5").alignment = { vertical: "middle", horizontal: "left" };

  const headers = ["Fechas", "Huésped / estado", "Canal", "Noches", data.usesDeclaredRates ? "Base USD" : "Pago USD", data.usesDeclaredRates ? "Base total Bs" : "Pago total Bs", "Comisión Booking Bs", "Ingreso neto Booking Bs", "Comisión administración Bs", "Limpieza y lavandería Bs", "Pago propietario Bs", "Motivo del bloqueo"];
  sheet.getRow(6).values = headers;
  sheet.getRow(6).height = 46;
  sheet.getRow(6).eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: `FF${navy}` } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = { bottom: { style: "medium", color: { argb: `FF${orange}` } } };
  });

  const firstDataRow = 7;
  // Keep cached formula results aligned with Excel's ROUND. Binary floating
  // point represents values such as 88.395 a fraction below the half-cent,
  // which would otherwise display 88.39 until Excel recalculates the file.
  const roundMoney = roundReportMoney;
  const checkoutIds = new Set((data.checkouts ?? []).map(({ id }) => id));
  const includedIds = new Set(data.rows.map(({ id }) => id));
  const serviceRows = (data.checkouts ?? []).filter(({ id }) => !includedIds.has(id)).map(({ id, date }) => ({
    id, checkIn: date, checkOut: date, guest: "Limpieza de salida", channel: "Servicio",
    nights: 0, receivedBOB: 0, receivedUSD: 0, reason: "", blocked: false,
  }));
  const rows = [...data.rows, ...serviceRows].sort((a, b) => a.checkIn.localeCompare(b.checkIn) || a.checkOut.localeCompare(b.checkOut));
  for (const [index, item] of rows.entries()) {
    const rowNumber = firstDataRow + index;
    const row = sheet.getRow(rowNumber);
    const hasCheckoutService = checkoutIds.has(item.id);
    row.values = [
      `${item.checkIn.slice(8, 10)}/${item.checkIn.slice(5, 7)} al ${item.checkOut.slice(8, 10)}/${item.checkOut.slice(5, 7)}`,
      item.guest,
      item.channel === "booking" ? "Booking.com" : item.channel === "direct" ? "Directo" : item.channel === "manual_block" ? "Bloqueo manual" : item.channel,
      item.nights,
      item.receivedUSD || null,
      null,
      null,
      null,
      null,
      null,
      null,
      item.reason || null,
      item.receivedBOB || null,
      hasCheckoutService ? 1 : null,
    ];
    const { received: totalBOB, booking: bookingCommissionBOB, net: netBookingIncomeBOB, administration: managementCommissionBOB } =
      ownerReservationAmounts(item.receivedBOB, item.receivedUSD, item.channel, data.exchangeRate, data.bookingCommissionBps, data.feeBps);
    const cleaningBOB = hasCheckoutService ? fixedServiceBOB : 0;
    row.getCell(6).value = { formula: `ROUND(M${rowNumber}+E${rowNumber}*$B$4,2)`, result: totalBOB };
    row.getCell(7).value = { formula: `IF(C${rowNumber}="Booking.com",ROUND(F${rowNumber}*$H$4,2),0)`, result: bookingCommissionBOB };
    row.getCell(8).value = { formula: `F${rowNumber}-G${rowNumber}`, result: netBookingIncomeBOB };
    row.getCell(9).value = { formula: `ROUND(H${rowNumber}*$E$4,2)`, result: managementCommissionBOB };
    row.getCell(10).value = { formula: `IF(N${rowNumber}=1,$K$4,0)`, result: cleaningBOB };
    row.getCell(11).value = { formula: `H${rowNumber}-I${rowNumber}-J${rowNumber}`, result: roundMoney(netBookingIncomeBOB - managementCommissionBOB - cleaningBOB) };
    row.height = 22;
    row.eachCell({ includeEmpty: true }, (cell, columnNumber) => {
      cell.font = { name: "Arial", size: 10, color: { argb: `FF${dark}` } };
      cell.alignment = { vertical: "middle", horizontal: columnNumber === 2 ? "left" : columnNumber <= 4 ? "center" : "right" };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: `FF${index % 2 === 0 ? "FFFFFF" : pale}` } };
      cell.border = { bottom: { style: "thin", color: { argb: `FF${line}` } } };
    });
    if (item.blocked) {
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF1F2" } };
      });
      row.getCell(2).font = { name: "Arial", size: 10, bold: true, color: { argb: "FFE11D48" } };
      row.getCell(12).font = { name: "Arial", size: 10, color: { argb: "FF9F1239" } };
      row.getCell(12).alignment = { vertical: "middle", horizontal: "left", wrapText: true };
    }
  }

  const totalRowNumber = firstDataRow + rows.length;
  const totalRow = sheet.getRow(totalRowNumber);
  totalRow.getCell(1).value = "TOTALES";
  if (rows.length > 0) {
    totalRow.getCell(4).value = { formula: `SUM(D${firstDataRow}:D${totalRowNumber - 1})`, result: rows.reduce((sum, item) => sum + item.nights, 0) };
    for (let column = 5; column <= 11; column += 1) {
      const letter = sheet.getColumn(column).letter;
      const result = rows.reduce((sum, _item, index) => sum + Number(sheet.getRow(firstDataRow + index).getCell(column).result || 0), 0);
      totalRow.getCell(column).value = { formula: `SUM(${letter}${firstDataRow}:${letter}${totalRowNumber - 1})`, result: roundMoney(result) };
    }
  } else {
    for (let column = 4; column <= 12; column += 1) totalRow.getCell(column).value = 0;
  }
  totalRow.height = 26;
  totalRow.eachCell({ includeEmpty: true }, (cell, columnNumber) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: `FF${teal}` } };
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.alignment = { vertical: "middle", horizontal: columnNumber === 1 ? "left" : "right" };
    cell.border = { top: { style: "medium", color: { argb: `FF${navy}` } }, bottom: { style: "medium", color: { argb: `FF${navy}` } } };
  });
  sheet.mergeCells(`A${totalRowNumber}:C${totalRowNumber}`);

  sheet.getColumn(5).numFmt = '"USD" #,##0.00;[Red]("USD" #,##0.00);-';
  [6, 7, 8, 9, 10, 11].forEach((column) => { sheet.getColumn(column).numFmt = '"Bs" #,##0.00;[Red]("Bs" #,##0.00);-'; });
  // Column E contains monetary values in the reservation table, but E4 is a
  // percentage. Reapply its cell-level format after styling the whole column.
  sheet.getCell("E4").numFmt = "0.0%";
  sheet.getCell("H4").numFmt = "0.0%";
  sheet.getColumn(4).numFmt = "0";
  const settlementRow = totalRowNumber + 2;
  sheet.mergeCells(`H${settlementRow}:J${settlementRow}`);
  sheet.mergeCells(`K${settlementRow}:L${settlementRow}`);
  sheet.getRow(settlementRow).height = 34;
  const settlementLabel = sheet.getCell(`H${settlementRow}`);
  const settlementAmount = sheet.getCell(`K${settlementRow}`);
  settlementLabel.value = "Pago final al propietario";
  settlementAmount.value = { formula: `K${totalRowNumber}`, result: Number(totalRow.getCell(11).result ?? 0) };
  settlementAmount.numFmt = '"Bs" #,##0.00;[Red]("Bs" #,##0.00);"Bs" 0.00';
  for (const cell of [settlementLabel, settlementAmount]) {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2F4F1" } };
    cell.font = { name: "Arial", size: cell === settlementLabel ? 12 : 14, bold: true, color: { argb: `FF${navy}` } };
    cell.alignment = { vertical: "middle", horizontal: cell === settlementLabel ? "left" : "right", indent: 1 };
  }
  if (rows.length > 0) sheet.autoFilter = { from: { row: 6, column: 1 }, to: { row: totalRowNumber - 1, column: 12 } };
  sheet.pageSetup.printArea = `A1:L${settlementRow}`;
  sheet.pageSetup.printTitlesRow = "6:6";
  sheet.headerFooter.oddFooter = "&LDeptosBO&CReporte de administración&RPage &P de &N";
  return workbook;
}
