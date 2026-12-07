import { isAdvisoryBookingEvent, isAvailabilityBlockEvent } from "@/lib/calendar-event-kind";

const DAY = 86_400_000;
const clients: Record<string, string> = {
  "luxe suites 113": "Henry Barrionuevo",
  "uptown nuu 10d": "Antonio Daniel Macchiavelli",
};

export const ownerName = (property: string) => clients[property.trim().toLowerCase()];
export function ownerUnitLabel(property: string, building: string) {
  const name = property.trim();
  const prefix = building.trim();
  if (!prefix || !name.toLowerCase().startsWith(prefix.toLowerCase() + " ")) return name;
  return name.slice(prefix.length).trim().replace(/^[·—–-]\s*/, "") || name;
}
export const reportDate = (date: Date) => date.toISOString().slice(0, 10);
const utc = (date: string) => new Date(`${date}T00:00:00Z`);
const daysBetween = (from: string, to: string) => Math.round((+utc(to) - +utc(from)) / DAY);
export const roundReportMoney = (value: number) => Math.sign(value) * Math.round((Math.abs(value) + 1e-9) * 100) / 100;
export const reportMoney = (value: number, currency = "BOB") =>
  `${currency === "USD" ? "USD" : "Bs"} ${value.toLocaleString("es-BO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export type DeclaredOwnerRate = { nightlyMinor: number; currency: string };

export function ownerReportBasis(
  reservation: { nights: number; lodgingAmount: number; lodgingCurrency: string; receivedBOB: number; receivedUSD: number },
  rate?: DeclaredOwnerRate,
) {
  if (!rate) return {
    reservationPrice: reservation.lodgingAmount, currency: reservation.lodgingCurrency,
    receivedBOB: reservation.receivedBOB / 100, receivedUSD: reservation.receivedUSD / 100, declared: false,
  };
  const total = rate.nightlyMinor * reservation.nights / 100;
  return {
    reservationPrice: total, currency: rate.currency, declared: true,
    receivedBOB: rate.currency === "BOB" ? total : 0, receivedUSD: rate.currency === "USD" ? total : 0,
  };
}

export function ownerReservationAmounts(receivedBOB: number, receivedUSD: number, channel: string, exchangeRate: number, bookingFeeBps: number, administrationFeeBps: number) {
  const received = roundReportMoney(receivedBOB + receivedUSD * exchangeRate);
  const booking = channel === "booking" ? roundReportMoney(received * bookingFeeBps / 10_000) : 0;
  const net = roundReportMoney(received - booking);
  return { received, booking, net, administration: roundReportMoney(net * administrationFeeBps / 10_000) };
}

type Rental = { checkIn: string; checkOut: string; totalPrice: number | null; nightlyPrice?: number | null; priceCurrency: string; ownerReportRate?: DeclaredOwnerRate | null };
export type OccupancySource = {
  rentals: Rental[];
  events: { startDate: string; endDate: string; platform: string; summary: string }[];
  blocks: { date: string }[];
};

export function ownerOccupancy(source: OccupancySource, from: string, end: string, exchangeRate: number) {
  const occupied = new Set<string>();
  const blocked = new Set(source.blocks.map(({ date }) => date).filter((date) => date >= from && date < end));
  const add = (set: Set<string>, start: string, finish: string) => {
    for (let time = +utc(start < from ? from : start), limit = +utc(finish > end ? end : finish); time < limit; time += DAY) {
      set.add(reportDate(new Date(time)));
    }
  };
  let quoted = 0;
  let pricedNights = 0;
  for (const rental of source.rentals) {
    add(occupied, rental.checkIn, rental.checkOut);
    const booked = daysBetween(rental.checkIn, rental.checkOut);
    const overlap = daysBetween(rental.checkIn < from ? from : rental.checkIn, rental.checkOut > end ? end : rental.checkOut);
    if (booked <= 0 || overlap <= 0) continue;
    const nightly = rental.ownerReportRate ? rental.ownerReportRate.nightlyMinor / 100
      : rental.totalPrice ? rental.totalPrice / booked : rental.nightlyPrice;
    if (nightly == null) continue;
    const currency = rental.ownerReportRate?.currency ?? rental.priceCurrency;
    quoted += nightly * (currency === "USD" ? exchangeRate : 1) * overlap;
    pricedNights += overlap;
  }
  for (const event of source.events) {
    if (isAdvisoryBookingEvent(event)) continue;
    add(isAvailabilityBlockEvent(event) ? blocked : occupied, event.startDate, event.endDate);
  }
  for (const date of occupied) blocked.delete(date);
  const free = Math.max(0, daysBetween(from, end) - occupied.size - blocked.size);
  return { occupied: occupied.size, blocked: blocked.size, free, quoted, pricedNights };
}

export type OwnerOccupancy = ReturnType<typeof ownerOccupancy>;
export const occupancyPercent = (stats: OwnerOccupancy) =>
  stats.occupied + stats.free ? stats.occupied / (stats.occupied + stats.free) : null;
export const averageNight = (stats: OwnerOccupancy) => stats.pricedNights ? stats.quoted / stats.pricedNights : null;

export const periodMonth = (date: string) => utc(date).toLocaleDateString("es-BO", { month: "long", year: "numeric", timeZone: "UTC" });
export const monthOffset = (monthStart: string, offset: number) => {
  const date = utc(monthStart);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return reportDate(date);
};

export type OwnerReportDetails = {
  property: string;
  building: string;
  owner?: string;
  from: string;
  to: string;
  issued: string;
  occupancyStart: string;
  occupancyEnd: string;
  exchangeRate: number;
  feeBps: number;
  bookingFeeBps: number;
  serviceFee: number;
  occupancy: OwnerOccupancy;
  history: { month: string; stats: OwnerOccupancy }[];
  reservations: {
    checkIn: string;
    checkOut: string;
    channel: string;
    nights: number;
    reservationPrice: number;
    currency: string;
    receivedBOB: number;
    receivedUSD: number;
    included: boolean;
    declared?: boolean;
  }[];
  cleanings: { date: string; amount: number }[];
  blockedPeriods: { checkIn: string; checkOut: string; nights: number }[];
};
