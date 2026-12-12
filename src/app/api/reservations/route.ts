import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { canManageProperty, listAccessiblePropertyIds } from "@/lib/ownership";
import { normalizePlatformSlug } from "@/lib/platforms";
import { parseReservationDate } from "@/lib/reservation-dates";
import { loadParkingAccommodation } from "@/lib/parking-reservation";
import { loadEffectiveLinkedStayRange } from "@/lib/linked-stay";
import { isAvailabilityBlockSummary } from "@/lib/calendar-event-kind";
import { amountToMinor, financialAllocations, isCurrency, VRBO_PAYOUT_RECEIVER } from "@/lib/finance";
import { recalculatePricingAfterReservation } from "@/lib/pricing-reservation-refresh";

export async function GET(request: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const propertyId = request.nextUrl.searchParams.get("propertyId");
    const accessibleIds = await listAccessiblePropertyIds(session.userId, session.role);
    const where = propertyId
      ? { propertyId: parseInt(propertyId), property: { id: { in: accessibleIds } }, status: "confirmed" }
      : { property: { id: { in: accessibleIds } }, status: "confirmed" };
    const reservations = await prisma.reservation.findMany({
      where,
      orderBy: { checkIn: "asc" },
      include: { _count: { select: { guests: true } }, moneyMovements: { include: { allocations: true }, orderBy: { occurredAt: "asc" } } },
    });
    return NextResponse.json(reservations);
  } catch (err) {
    console.error("Route error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const {
      name,
      checkIn,
      checkOut,
      platform,
      propertyId,
      linkedEventUid,
      linkedEventPlatform,
      linkedEventRole,
      nightlyPrice,
      totalPrice,
      priceCurrency,
      recordVrboReceipt,
      guaranteeAmount,
      guaranteeCurrency,
      hasParking,
      parkingNightlyPrice,
      parkingTotalPrice,
      parkingCurrency,
      note,
      extensionOfId,
      bookingOriginalPropertyId,
      parkingForReservationId,
      parkingForCalendarEventId,
    } = await request.json();
    const hasParkingLink = parkingForReservationId != null || parkingForCalendarEventId != null;
    if (
      (parkingForReservationId != null && parkingForCalendarEventId != null) ||
      (!hasParkingLink && (typeof name !== "string" || !name.trim())) ||
      !Number.isInteger(propertyId) ||
      propertyId <= 0 ||
      (platform !== undefined && typeof platform !== "string") ||
      (linkedEventPlatform !== undefined &&
        linkedEventPlatform !== null &&
        typeof linkedEventPlatform !== "string") ||
      (linkedEventRole !== undefined &&
        linkedEventRole !== null &&
        typeof linkedEventRole !== "string") ||
      (nightlyPrice !== undefined && nightlyPrice !== null &&
        (typeof nightlyPrice !== "number" || !Number.isFinite(nightlyPrice) || nightlyPrice < 0)) ||
      (totalPrice !== undefined && totalPrice !== null &&
        (typeof totalPrice !== "number" || !Number.isFinite(totalPrice) || totalPrice < 0)) ||
      (priceCurrency !== undefined && !isCurrency(priceCurrency)) ||
      (recordVrboReceipt !== undefined && typeof recordVrboReceipt !== "boolean") ||
      (guaranteeAmount !== undefined && guaranteeAmount !== null &&
        (typeof guaranteeAmount !== "number" || !Number.isFinite(guaranteeAmount) || guaranteeAmount < 0)) ||
      (guaranteeCurrency !== undefined && guaranteeCurrency !== "BOB") ||
      (hasParking !== undefined && typeof hasParking !== "boolean") ||
      (parkingNightlyPrice !== undefined && parkingNightlyPrice !== null &&
        (typeof parkingNightlyPrice !== "number" || !Number.isFinite(parkingNightlyPrice) || parkingNightlyPrice < 0)) ||
      (parkingTotalPrice !== undefined && parkingTotalPrice !== null &&
        (typeof parkingTotalPrice !== "number" || !Number.isFinite(parkingTotalPrice) || parkingTotalPrice < 0)) ||
      (parkingCurrency !== undefined && !isCurrency(parkingCurrency)) ||
      (note !== undefined && note !== null &&
        (typeof note !== "string" || note.trim().length > 2000)) ||
      (parkingForReservationId != null && (!Number.isInteger(parkingForReservationId) || parkingForReservationId <= 0)) ||
      (extensionOfId !== undefined && extensionOfId !== null &&
        (!Number.isInteger(extensionOfId) || extensionOfId <= 0)) ||
      (bookingOriginalPropertyId !== undefined && bookingOriginalPropertyId !== null &&
        (!Number.isInteger(bookingOriginalPropertyId) || bookingOriginalPropertyId <= 0))
    ) {
      return NextResponse.json({ error: "Invalid reservation data" }, { status: 400 });
    }

    if (!(await canManageProperty(propertyId, session.userId, session.role))) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const property = await prisma.property.findUniqueOrThrow({ where: { id: propertyId }, select: { name: true, financialModel: true, userId: true, financialOperator: true, managementFeeBps: true, managementBeneficiary: true } });
    const isParking = property.financialModel === "parking";
    const stay = isParking && hasParkingLink
      ? await loadParkingAccommodation({ reservationId: parkingForReservationId, calendarEventId: parkingForCalendarEventId }, property, session)
      : null;
    if (hasParkingLink && !stay) {
      return NextResponse.json({ error: "Selecciona una reserva de alojamiento del mismo edificio." }, { status: 400 });
    }

    const checkInDate = parseReservationDate(checkIn ?? stay?.checkIn.toISOString());
    const checkOutDate = parseReservationDate(checkOut ?? stay?.checkOut.toISOString());
    if (!checkInDate) {
      return NextResponse.json({ error: "Invalid checkIn date" }, { status: 400 });
    }
    if (!checkOutDate) {
      return NextResponse.json({ error: "Invalid checkOut date" }, { status: 400 });
    }
    if (checkOutDate <= checkInDate) {
      return NextResponse.json({ error: "checkOut must be after checkIn" }, { status: 400 });
    }
    const requestedPlatform = normalizePlatformSlug(platform || (isParking ? "direct" : "airbnb"));
    if (isParking && (requestedPlatform !== "direct" || hasParking || guaranteeAmount || linkedEventUid)) {
      return NextResponse.json({ error: "El parqueo se registra como reserva directa e independiente." }, { status: 400 });
    }
    if ((requestedPlatform === "airbnb" || requestedPlatform === "booking") &&
        (nightlyPrice != null || totalPrice != null) && priceCurrency !== "USD") {
      return NextResponse.json({ error: `${requestedPlatform === "booking" ? "Booking" : "Airbnb"} amounts must use USD` }, { status: 400 });
    }
    if (requestedPlatform === "booking" && bookingOriginalPropertyId == null) {
      return NextResponse.json({ error: "Booking original property is required" }, { status: 400 });
    }
    if (bookingOriginalPropertyId != null && !(await canManageProperty(bookingOriginalPropertyId, session.userId, session.role))) {
      return NextResponse.json({ error: "Invalid Booking original property" }, { status: 400 });
    }

    let extensionRootId: number | null = null;
    if (extensionOfId != null) {
      const requestedRoot = await prisma.reservation.findFirst({
        where: { id: extensionOfId, propertyId, status: "confirmed" },
        select: { id: true, extensionOfId: true, checkOut: true },
      });
      if (!requestedRoot || requestedRoot.extensionOfId) {
        return NextResponse.json({ error: "Invalid extension root" }, { status: 409 });
      }
      const existingExtensions = await prisma.reservation.findMany({
        where: { extensionOfId: requestedRoot.id, status: "confirmed" },
        select: { checkOut: true },
      });
      const familyEnd = [requestedRoot.checkOut, ...existingExtensions.map((item) => item.checkOut)]
        .reduce((latest, value) => value > latest ? value : latest);
      if (checkInDate.getTime() !== familyEnd.getTime()) {
        return NextResponse.json(
          { error: "Extension must start at the current checkout" },
          { status: 409 },
        );
      }
      if (guaranteeAmount != null && guaranteeAmount !== 0) {
        return NextResponse.json({ error: "Extension cannot add a guarantee" }, { status: 400 });
      }
      extensionRootId = requestedRoot.id;
    }

    // Check overlap with existing DeptosBO reservations on the same
    // property. The host can't have two reservations covering the same
    // night.
    const overlap = await prisma.reservation.findFirst({
      where: {
        propertyId,
        status: "confirmed",
        checkIn: { lt: checkOutDate },
        checkOut: { gt: checkInDate },
      },
      select: { name: true, checkIn: true, checkOut: true },
    });
    if (overlap) {
      return NextResponse.json(
        {
          error: "Overlapping reservation exists",
          existing: {
            name: overlap.name,
            checkIn: overlap.checkIn,
            checkOut: overlap.checkOut,
          },
        },
        { status: 409 }
      );
    }

    // Check overlap with synced calendar events (iCal-imported bookings
    // from Airbnb / Booking / Vrbo). Without this guard a host can
    // create a manual reservation on dates already booked from another
    // platform — the calendar grid would render it as a conflict but
    // the API would silently accept the double-booking, and the iCal
    // feed would expose both events to other platforms. The host
    // wanted to be warned upfront.
    //
    // EXCEPT when the new reservation IS a claim of one specific iCal
    // event (linkedEventUid in the request body). The bar-claim flow
    // POSTs with the same dates as the iCal event being named, so the
    // event would always match its own overlap check and 409. A UID is
    // only unique within a property's platform feed, so validate and
    // exclude the exact (property, platform, uid) source. Another
    // platform can legitimately emit the same UID and must still be
    // treated as a conflicting booking.
    const hasLinkedSource =
      linkedEventUid !== undefined &&
      linkedEventUid !== null &&
      linkedEventUid !== "";
    const startDateStr = checkInDate.toISOString().substring(0, 10);
    const endDateStr = checkOutDate.toISOString().substring(0, 10);
    let reservationPlatform = requestedPlatform === "vrbo" ? "vrbo" : platform || "airbnb";
    let sourceIdentity: { platform: string; uid: string } | null = null;
    let sourceRole: "claim" | "extension" | null = null;

    if (hasLinkedSource) {
      // New clients send linkedEventPlatform because an extension's actual
      // channel is Direct. Legacy clients sent only `platform`; keep accepting
      // that shape and infer claim vs extension from the validated geometry.
      const rawSourcePlatform = linkedEventPlatform ?? platform;
      if (
        typeof rawSourcePlatform !== "string" ||
        typeof linkedEventUid !== "string"
      ) {
        return NextResponse.json(
          { error: "Invalid linked calendar event" },
          { status: 400 },
        );
      }

      const normalizedPlatform = normalizePlatformSlug(rawSourcePlatform);
      const normalizedUid = linkedEventUid.trim();
      if (!normalizedPlatform || !normalizedUid) {
        return NextResponse.json(
          { error: "Invalid linked calendar event" },
          { status: 400 },
        );
      }

      const linkedSource = await prisma.calendarEvent.findFirst({
        where: {
          propertyId,
          platform: normalizedPlatform,
          uid: normalizedUid,
        },
        select: { id: true, startDate: true, endDate: true },
      });
      if (!linkedSource) {
        return NextResponse.json(
          { error: "Linked calendar event not found" },
          { status: 409 },
        );
      }

      const effectiveSource = await loadEffectiveLinkedStayRange({
        propertyId,
        sourcePlatform: normalizedPlatform,
        sourceUid: normalizedUid,
        source: linkedSource,
      });
      const overlapsSource =
        effectiveSource.startDate < endDateStr &&
        effectiveSource.endDate > startDateStr;
      const abutsSource =
        endDateStr === effectiveSource.startDate ||
        startDateStr === effectiveSource.endDate;
      if (!overlapsSource && !abutsSource) {
        return NextResponse.json(
          { error: "Linked booking relationship cannot be changed" },
          { status: 409 },
        );
      }

      const inferredRole: "claim" | "extension" = overlapsSource
        ? "claim"
        : "extension";
      const requestedRole =
        linkedEventRole === undefined ||
        linkedEventRole === null ||
        linkedEventRole === ""
          ? null
          : linkedEventRole;
      if (
        requestedRole !== null &&
        (requestedRole !== "claim" && requestedRole !== "extension")
      ) {
        return NextResponse.json(
          { error: "Invalid linked calendar event role" },
          { status: 400 },
        );
      }
      if (requestedRole !== null && requestedRole !== inferredRole) {
        return NextResponse.json(
          { error: "Linked booking relationship cannot be changed" },
          { status: 409 },
        );
      }

      sourceRole = requestedRole ?? inferredRole;
      // The platform field is the actual booking/payment channel. A manually
      // agreed extension must be exported back to every OTA, including the
      // source OTA, so it is Direct rather than masquerading as source-owned.
      reservationPlatform =
        sourceRole === "extension" ? "direct" : normalizedPlatform;
      sourceIdentity = { platform: normalizedPlatform, uid: normalizedUid };
    } else if (
      linkedEventPlatform !== undefined ||
      linkedEventRole !== undefined
    ) {
      return NextResponse.json(
        { error: "Invalid linked calendar event" },
        { status: 400 },
      );
    }

    if (reservationPlatform === "vrbo" && priceCurrency === "BOB") {
      return NextResponse.json({ error: "Las reservas de Vrbo se registran en USD." }, { status: 400 });
    }
    const vrboReceiptMinor = recordVrboReceipt && typeof totalPrice === "number" ? amountToMinor(totalPrice) : 0;
    if (recordVrboReceipt && (reservationPlatform !== "vrbo" || sourceRole !== "claim" || vrboReceiptMinor <= 0 || !Number.isSafeInteger(vrboReceiptMinor))) {
      return NextResponse.json({ error: "Indica un monto recibido en USD para vincular el cobro de Vrbo." }, { status: 400 });
    }

    const claimedSources = await prisma.reservation.findMany({
      where: {
        propertyId,
        status: "confirmed",
        linkedEventRole: "claim",
        linkedEventUid: { not: null },
      },
      select: { linkedEventUid: true, linkedEventPlatform: true, platform: true },
    });
    const claimedSourceExclusions = claimedSources.flatMap((claim) =>
      claim.linkedEventUid
        ? [{
            NOT: {
              platform: claim.linkedEventPlatform || claim.platform,
              uid: claim.linkedEventUid,
            },
          }]
        : [],
    );
    const sourceExclusions = sourceIdentity ? [{ NOT: sourceIdentity }] : [];
    const overlapExclusions = [...claimedSourceExclusions, ...sourceExclusions];
    const syncedOverlapWhere = {
        propertyId,
        platform: { not: "booking" },
        startDate: { lt: endDateStr },
        endDate: { gt: startDateStr },
        ...(claimedSourceExclusions.length > 0
          ? { AND: overlapExclusions }
          : sourceIdentity
            ? { NOT: sourceIdentity }
            : {}),
    };
    let syncedOverlap = await prisma.calendarEvent.findFirst({
      where: syncedOverlapWhere,
      select: { summary: true, platform: true, startDate: true, endDate: true },
    });
    const ignoredAvailabilityBlocks: Array<{
      summary: string;
      platform: string;
      startDate: string;
      endDate: string;
    }> = [];
    while (
      syncedOverlap &&
      isAvailabilityBlockSummary(syncedOverlap.summary) &&
      ignoredAvailabilityBlocks.length < 100
    ) {
      ignoredAvailabilityBlocks.push(syncedOverlap);
      syncedOverlap = await prisma.calendarEvent.findFirst({
        where: {
          ...syncedOverlapWhere,
          AND: [
            ...(claimedSourceExclusions.length > 0 ? overlapExclusions : []),
            ...ignoredAvailabilityBlocks.map((block) => ({ NOT: block })),
          ],
        },
        select: { summary: true, platform: true, startDate: true, endDate: true },
      });
    }
    if (syncedOverlap) {
      return NextResponse.json(
        {
          error: "Overlapping booking from another platform",
          existing: {
            name: syncedOverlap.summary || syncedOverlap.platform,
            checkIn: syncedOverlap.startDate,
            checkOut: syncedOverlap.endDate,
            platform: syncedOverlap.platform,
          },
        },
        { status: 409 }
      );
    }

    const reservation = await prisma.reservation.create({
      data: {
        name: stay?.name ?? name.trim(),
        checkIn: checkInDate,
        checkOut: checkOutDate,
        platform: reservationPlatform,
        linkedEventUid: sourceIdentity?.uid || null,
        linkedEventPlatform: sourceIdentity?.platform || null,
        linkedEventRole: sourceRole,
        ...(nightlyPrice !== undefined ? { nightlyPrice } : {}),
        ...(totalPrice !== undefined ? { totalPrice } : {}),
        ...(reservationPlatform === "vrbo" ? { priceCurrency: "USD" } : priceCurrency !== undefined ? { priceCurrency } : {}),
        ...(vrboReceiptMinor > 0 && { moneyMovements: { create: {
          propertyId, type: "lodging", amountMinor: vrboReceiptMinor, currency: "USD", paymentMethod: "vrbo",
          receivedBy: VRBO_PAYOUT_RECEIVER, source: "manual",
          allocations: { create: financialAllocations(vrboReceiptMinor, property) },
        } } }),
        ...(guaranteeAmount !== undefined ? { guaranteeAmount } : {}),
        ...(guaranteeCurrency !== undefined ? { guaranteeCurrency: "BOB" } : {}),
        ...(hasParking !== undefined ? { hasParking } : {}),
        ...(parkingNightlyPrice !== undefined ? { parkingNightlyPrice } : {}),
        ...(parkingTotalPrice !== undefined ? { parkingTotalPrice } : {}),
        ...(parkingCurrency !== undefined ? { parkingCurrency } : {}),
        ...(note !== undefined ? { note: typeof note === "string" && note.trim() ? note.trim() : null } : {}),
        ...(extensionRootId ? { extensionOfId: extensionRootId } : {}),
        ...(requestedPlatform === "booking" ? { bookingOriginalPropertyId } : {}),
        parkingForReservationId,
        parkingForCalendarEventId,
        propertyId,
      },
    });

    // Clean up open / closed overrides that the new reservation just
    // made obsolete. The iCal feed already silently filters them
    // (commit a629700), but leaving them in the DB is a footgun:
    // when the reservation is later deleted, the overrides "wake up"
    // and the dates revert to force-open / force-closed — almost
    // certainly not what the host wants. Cleaning at write time keeps
    // the data model honest.
    //
    // Only OPEN and CLOSED override types are cleared. CLEANING
    // overrides are kept — those are deliberate scheduling for the
    // cleaner that's independent of whether a reservation exists
    // (the host may have manually scheduled cleaning for the next
    // guest's check-in day, which is exactly the scenario commit
    // cd71074 enabled).
    const datesToClear: string[] = [];
    {
      const d = new Date(checkInDate);
      while (d < checkOutDate) {
        datesToClear.push(d.toISOString().substring(0, 10));
        d.setDate(d.getDate() + 1);
      }
    }
    if (datesToClear.length > 0) {
      await prisma.dateOverride.deleteMany({
        where: {
          propertyId,
          date: { in: datesToClear },
          type: { in: ["open", "closed"] },
        },
      });
    }

    await logAudit(session.userId, "create", "reservation", reservation.id, {
      parkingForReservationId: reservation.parkingForReservationId,
      parkingForCalendarEventId: reservation.parkingForCalendarEventId,
      name: reservation.name,
      propertyId,
      checkIn: reservation.checkIn,
      checkOut: reservation.checkOut,
      platform: reservation.platform,
      linkedEventPlatform: reservation.linkedEventPlatform,
      linkedEventRole: reservation.linkedEventRole,
      nightlyPrice: reservation.nightlyPrice,
      totalPrice: reservation.totalPrice,
      priceCurrency: reservation.priceCurrency,
      guaranteeAmount: reservation.guaranteeAmount,
      guaranteeCurrency: reservation.guaranteeCurrency,
      hasParking: reservation.hasParking,
      parkingNightlyPrice: reservation.parkingNightlyPrice,
      parkingTotalPrice: reservation.parkingTotalPrice,
      parkingCurrency: reservation.parkingCurrency,
      note: reservation.note,
      extensionOfId: reservation.extensionOfId,
    });
    if (!isParking) await recalculatePricingAfterReservation("direct");
    return NextResponse.json(reservation);
  } catch (err) {
    if (String(err).includes("parking_reservation_overlap")) {
      return NextResponse.json({ error: "El parqueo ya está reservado para parte de esas fechas." }, { status: 409 });
    }
    console.error("Route error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
