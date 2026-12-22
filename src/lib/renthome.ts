import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { addDateDays, boliviaDateString, evaluatePropertyAvailability, MAX_STAY_NIGHTS, parseAvailabilityQuery, unblockedPropertyNights } from "@/lib/messaging-availability";
import type { RentHomeDetails } from "@/lib/renthome-listing-details";
import { calculateCalendarStayQuote } from "@/lib/pricing-stay-quote";
import { getStayQuoteConfig } from "@/lib/pricing-stay-quote-config";
import { rentHomeBuilding } from "@/lib/renthome-buildings";
import { rentHomeCanCheckIn, rentHomeCanOfferSingleNight, rentHomeMinimumNights, rentHomeSingleNightWindow, type RentHomeAvailabilityCalendar } from "@/lib/renthome-availability-calendar";
import { rentHomeLaunchQuote } from "@/lib/renthome-public";

export function rentHomeOwner() {
  const id = Number(process.env.RENTHOME_OWNER_ID);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function readListing(listing: { detailsJson: string; photosJson: string }) {
  const details = JSON.parse(listing.detailsJson) as Omit<RentHomeDetails, "city" | "locationNotes"> & Partial<Pick<RentHomeDetails, "city" | "locationNotes">>;
  return { details: { city: "", locationNotes: "", ...details }, photos: JSON.parse(listing.photosJson) as string[] };
}

export async function rentHomePublishedListing(propertyId: number) {
  const owner = rentHomeOwner();
  if (!owner) return null;
  const [property, listing] = await Promise.all([
    prisma.property.findFirst({ where: { id: propertyId, userId: owner, isPaused: false, financialModel: { not: "parking" } }, select: { id: true } }),
    prisma.rentHomeListing.findUnique({ where: { propertyId, published: true } }),
  ]);
  return property && listing ? readListing(listing) : null;
}

export async function rentHomeServedGuestCount() {
  const owner = rentHomeOwner();
  if (!owner) return 0;
  const stays = await prisma.reservation.findMany({ where: {
    checkOut: { lt: new Date(`${boliviaDateString()}T00:00:00Z`) }, status: "confirmed", extensionOfId: null,
    property: { userId: owner, financialModel: { not: "parking" } },
  }, select: { _count: { select: { guests: true } } } });
  return stays.reduce((count, stay) => count + Math.max(1, stay._count.guests), 0);
}

export function rentHomeDates(input: { checkIn?: unknown; checkOut?: unknown; guests?: unknown }) {
  const checkIn = typeof input.checkIn === "string" ? input.checkIn : "";
  const checkOut = typeof input.checkOut === "string" ? input.checkOut : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkIn) || !/^\d{4}-\d{2}-\d{2}$/.test(checkOut)) throw new Error("Selecciona fechas válidas.");
  const guests = String(input.guests ?? "");
  if (!/^\d{1,2}$/.test(guests) || Number(guests) < 1 || Number(guests) > 50) throw new Error("Indica una cantidad de huéspedes válida.");
  let query;
  try { query = parseAvailabilityQuery(new URLSearchParams({ checkIn, checkOut, guests })); }
  catch { throw new Error("Selecciona una estadía válida a partir de hoy."); }
  const minimum = rentHomeMinimumNights(checkIn, checkOut, 2, rentHomeSingleNightWindow(checkIn, boliviaDateString()));
  if (query.nights < minimum) throw new Error(minimum === 3
    ? "Las estadías que incluyen Navidad o Año Nuevo requieren al menos 3 noches."
    : "Una noche solo se puede solicitar para hoy y está sujeta a disponibilidad.");
  return query;
}

const availabilityFields = {
  id: true, name: true, minNights: true, bookingWindow: true, checkInTime: true, checkOutTime: true, cleaningEnabled: true, isPaused: true,
  pricingProfile: { select: { building: true } },
  reservations: { where: { status: "confirmed" }, select: { checkIn: true, checkOut: true } },
  calendarEvents: { where: { platform: { not: "booking" } }, select: { startDate: true, endDate: true, summary: true } },
  calendarLinks: { select: { bufferBefore: true, bufferAfter: true, lastFetchedAt: true, lastError: true } },
  dateOverrides: { select: { date: true, type: true } },
} satisfies Prisma.PropertySelect;

export async function rentHomeSingleNightIds(db: Prisma.TransactionClient, owner: number, date: string, today: string) {
  if (!rentHomeSingleNightWindow(date, today)) return new Set<number>();
  const event = await db.marketEvent.findFirst({
    where: { city: "Santa Cruz de la Sierra", startsOn: { lte: date }, endsOn: { gte: date }, status: "confirmed", impactBps: { gt: 0 } },
    select: { id: true },
  });
  if (event) return new Set<number>();
  const listings = await db.rentHomeListing.findMany({ where: { published: true }, select: { propertyId: true } });
  const propertyIds = listings.map(({ propertyId }) => propertyId);
  const [properties, policies, prices] = await Promise.all([
    db.property.findMany({ where: { id: { in: propertyIds }, userId: owner, financialModel: { not: "parking" }, isPaused: false }, select: availabilityFields }),
    db.pricingPolicy.findMany({ where: { propertyId: { in: propertyIds }, channel: "direct", isActive: true }, select: { propertyId: true } }),
    db.dailyPrice.findMany({ where: { propertyId: { in: propertyIds }, date, directBobMinor: { gt: 0 } }, select: { propertyId: true } }),
  ]);
  const priced = new Set(prices.map(({ propertyId }) => propertyId));
  const hasPolicy = new Set(policies.map(({ propertyId }) => propertyId));
  const inventory = properties.filter((p) => priced.has(p.id) && hasPolicy.has(p.id) && date < addDateDays(today, p.bookingWindow))
    .map((p) => ({
      ...p,
      building: /^(?:sky\s+)?eclipse(?:\s|$)/i.test(p.name.trim())
        ? "Sky Eclipse"
        : rentHomeBuilding(p.name, p.pricingProfile?.building),
      open: unblockedPropertyNights(p, [date]).length > 0,
    }));
  return new Set(inventory.filter((p) => {
    if (!p.open) return false;
    const peers = inventory.filter((peer) => peer.building === p.building);
    const free = peers.filter((peer) => peer.open && peer.minNights <= 2).length;
    return rentHomeCanOfferSingleNight(p.building, p.minNights, free, peers.length);
  }).map(({ id }) => id));
}

function allowsRentHomeStay(property: Parameters<typeof evaluatePropertyAvailability>[0], query: ReturnType<typeof rentHomeDates>, singles: Set<number>, now: Date) {
  const minNights = rentHomeMinimumNights(query.checkIn, query.checkOut, property.minNights, singles.has(property.id));
  return evaluatePropertyAvailability({ ...property, minNights }, query, now).dateStatus === "available";
}

export async function rentHomeAvailability(db: Prisma.TransactionClient, propertyId: number, query: ReturnType<typeof rentHomeDates>) {
  const owner = rentHomeOwner();
  if (!owner) return false;
  const property = await db.property.findFirst({ where: { id: propertyId, userId: owner, financialModel: { not: "parking" } }, select: availabilityFields });
  if (!property) return false;
  const now = new Date();
  const singles = query.nights === 1 ? await rentHomeSingleNightIds(db, owner, query.checkIn, boliviaDateString(now)) : new Set<number>();
  return allowsRentHomeStay(property, query, singles, now);
}

export async function rentHomeAvailabilityCalendar(propertyId: number): Promise<RentHomeAvailabilityCalendar | null> {
  const owner = rentHomeOwner();
  if (!owner) return null;
  const [listing, property] = await Promise.all([
    prisma.rentHomeListing.findUnique({ where: { propertyId }, select: { published: true } }),
    prisma.property.findFirst({ where: { id: propertyId, userId: owner, financialModel: { not: "parking" }, isPaused: false }, select: availabilityFields }),
  ]);
  if (!property || !listing?.published) return null;

  const today = boliviaDateString();
  const cutoff = addDateDays(today, property.bookingWindow);
  const prices = await prisma.dailyPrice.findMany({
    where: { propertyId, date: { gte: today, lt: cutoff }, directBobMinor: { gt: 0 } },
    select: { date: true },
    orderBy: { date: "asc" },
  });
  const minNights = Math.max(2, property.minNights);
  const singleNightDates = (await rentHomeSingleNightIds(prisma, owner, today, today)).has(propertyId) ? [today] : [];
  const ranges: RentHomeAvailabilityCalendar["ranges"] = [];
  for (const date of unblockedPropertyNights(property, prices.map(({ date }) => date))) {
    const end = addDateDays(date, 1);
    const previous = ranges.at(-1);
    if (previous?.end === date) previous.end = end;
    else ranges.push({ start: date, end });
  }
  const calendar = { minNights, maxNights: MAX_STAY_NIGHTS, ranges, singleNightDates };
  return { ...calendar, ranges: ranges.filter(({ start }) =>
    rentHomeCanCheckIn(calendar, start) || singleNightDates.some((date) => date >= start && rentHomeCanCheckIn(calendar, date)),
  ) };
}

export async function rentHomeCatalog(query?: ReturnType<typeof rentHomeDates>, includeSmaller = false) {
  const owner = rentHomeOwner();
  if (!owner) return [];
  const listings = await prisma.rentHomeListing.findMany({ where: { published: true } });
  const properties = await prisma.property.findMany({
    where: { id: { in: listings.map((item) => item.propertyId) }, userId: owner, financialModel: { not: "parking" }, isPaused: false },
    select: { id: true, name: true, pricingProfile: { select: { building: true } }, checkInTime: true, checkOutTime: true },
    orderBy: { name: "asc" },
  });
  const byId = new Map(listings.map((item) => [item.propertyId, item]));
  const catalog = properties.map(({ name, pricingProfile, ...property }) => {
    const listing = readListing(byId.get(property.id)!);
    return { ...property, ...listing, building: rentHomeBuilding(name, pricingProfile?.building) };
  });
  if (!query) {
    const fromPrices = await rentHomeStartingPrices(owner, catalog.map(({ id }) => id));
    return catalog.map((property) => ({ ...property, fromMinor: fromPrices.get(property.id) ?? null, totalMinor: null, savingsMinor: 0, launchSavingsMinor: 0 }));
  }
  const candidates = catalog.filter((property) => includeSmaller || property.details.capacity >= (query.guests ?? 1));
  if (!candidates.length) return [];
  const availability = await prisma.property.findMany({
    where: { id: { in: candidates.map(({ id }) => id) }, userId: owner, financialModel: { not: "parking" }, isPaused: false },
    select: availabilityFields,
  });
  const now = new Date();
  const singles = query.nights === 1 ? await rentHomeSingleNightIds(prisma, owner, query.checkIn, boliviaDateString(now)) : new Set<number>();
  const availableIds = new Set(availability.filter((property) => allowsRentHomeStay(property, query, singles, now)).map(({ id }) => id));
  if (!availableIds.size) return [];

  const propertyIds = [...availableIds];
  const [quoteConfig, prices] = await Promise.all([
    getStayQuoteConfig(propertyIds, owner, ["direct"]),
    prisma.dailyPrice.findMany({
      where: { propertyId: { in: propertyIds }, date: { gte: query.checkIn, lt: query.checkOut } },
      select: { propertyId: true, date: true, directBobMinor: true, reasonSummary: true },
    }),
  ]);
  const pricesByProperty = new Map<number, Map<string, (typeof prices)[number]>>();
  for (const price of prices) {
    const byDate = pricesByProperty.get(price.propertyId) ?? new Map();
    byDate.set(price.date, price);
    pricesByProperty.set(price.propertyId, byDate);
  }
  const dates = Array.from({ length: query.nights }, (_, offset) => addDateDays(query.checkIn, offset));
  const policies = new Map(quoteConfig.policies.map((policy) => [policy.propertyId, policy]));
  return candidates.flatMap((property) => {
    const byDate = pricesByProperty.get(property.id);
    if (!byDate) return [];
    const nightly = [];
    for (const date of dates) {
      const row = byDate.get(date);
      if (!row?.directBobMinor || row.directBobMinor < 1) return [];
      nightly.push({ date, priceMinor: row.directBobMinor, reasons: row.reasonSummary });
    }
    const { totalMinor, savingsMinor, launchSavingsMinor } = rentHomeLaunchQuote(calculateCalendarStayQuote(nightly, policies.get(property.id), quoteConfig, {
      premiumSingleNight: query.nights === 1,
    }));
    return [{ ...property, fromMinor: null, totalMinor, savingsMinor, launchSavingsMinor }];
  });
}

async function rentHomeStartingPrices(owner: number, propertyIds: number[]) {
  const result = new Map<number, number>();
  if (!propertyIds.length) return result;
  const today = boliviaDateString();
  const [properties, prices, quoteConfig, singles] = await Promise.all([
    prisma.property.findMany({ where: { id: { in: propertyIds }, userId: owner, isPaused: false }, select: availabilityFields }),
    prisma.dailyPrice.findMany({
      where: { propertyId: { in: propertyIds }, date: { gte: today, lt: addDateDays(today, MAX_STAY_NIGHTS) }, directBobMinor: { gt: 0 } },
      select: { propertyId: true, date: true, directBobMinor: true, reasonSummary: true },
      orderBy: { date: "asc" },
    }),
    getStayQuoteConfig(propertyIds, owner, ["direct"]),
    rentHomeSingleNightIds(prisma, owner, today, today),
  ]);
  for (const property of properties) {
    const cutoff = addDateDays(today, property.bookingWindow);
    const rates = prices.filter((row) => row.propertyId === property.id && row.date < cutoff);
    const available = new Set(unblockedPropertyNights(property, rates.map(({ date }) => date)));
    const rows = new Map(rates.filter(({ date }) => available.has(date)).map((row) => [row.date, row]));
    const policy = quoteConfig.policies.find(({ propertyId }) => propertyId === property.id);
    for (const checkIn of rows.keys()) {
      const single = checkIn === today && singles.has(property.id);
      const min = single ? 1 : Math.max(2, property.minNights);
      for (const nights of new Set([min, Math.max(2, property.minNights), Math.max(3, property.minNights)])) {
        const checkOut = addDateDays(checkIn, nights);
        if (checkOut > cutoff || nights < rentHomeMinimumNights(checkIn, checkOut, property.minNights, single)) continue;
        const nightly = Array.from({ length: nights }, (_, offset) => rows.get(addDateDays(checkIn, offset)))
          .flatMap((row) => row ? [{ date: row.date, priceMinor: row.directBobMinor!, reasons: row.reasonSummary }] : []);
        if (nightly.length !== nights) continue;
        const quote = rentHomeLaunchQuote(calculateCalendarStayQuote(nightly, policy, quoteConfig, { premiumSingleNight: nights === 1 }));
        const average = Math.round(quote.totalMinor / nights);
        result.set(property.id, Math.min(result.get(property.id) ?? Infinity, average));
      }
    }
  }
  return result;
}
