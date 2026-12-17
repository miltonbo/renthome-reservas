import { reservationNights } from "./reservation-dates";

export type RentHomeAvailabilityCalendar = {
  minNights: number;
  maxNights: number;
  ranges: { start: string; end: string }[];
  singleNightDates?: string[];
};

function shiftDate(date: string, days: number) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function rentHomePeakNight(date: string) {
  return ["12-24", "12-25", "12-31", "01-01"].includes(date.slice(5));
}

export function rentHomeSingleNightWindow(date: string, today: string) {
  return Boolean(date && date === today && !rentHomePeakNight(date));
}

export function rentHomeCanOfferSingleNight(building: string, minNights: number, freePeers: number, totalPeers: number) {
  return Boolean(building && !/^(?:sky\s+)?eclipse$/i.test(building.trim()) &&
    minNights <= 2 && freePeers >= 2 && freePeers / totalPeers >= 0.4);
}

export function rentHomeMinimumNights(checkIn: string, checkOut: string, defaultMinimum = 2, singleAllowed = false) {
  const minimum = singleAllowed && defaultMinimum <= 2 ? 1 : Math.max(2, defaultMinimum);
  if (minimum >= 3 || !checkIn) return minimum;
  const nights = Math.max(1, reservationNights(checkIn, checkOut));
  for (let i = 0; i < nights; i++) {
    if (rentHomePeakNight(shiftDate(checkIn, i))) return 3;
  }
  return minimum;
}

export function rentHomeCanCheckIn(calendar: RentHomeAvailabilityCalendar, date: string) {
  const shortest = calendar.singleNightDates?.includes(date) && calendar.minNights <= 2 ? 1 : Math.max(2, calendar.minNights);
  return shortest <= calendar.maxNights && rentHomeCanCheckOut(calendar, date, shiftDate(date, shortest)) ||
    (shortest < 3 && calendar.maxNights >= 3 && rentHomeCanCheckOut(calendar, date, shiftDate(date, 3)));
}

export function rentHomeCanCheckOut(calendar: RentHomeAvailabilityCalendar, checkIn: string, checkOut: string) {
  const nights = reservationNights(checkIn, checkOut);
  const minimum = rentHomeMinimumNights(checkIn, checkOut, calendar.minNights, calendar.singleNightDates?.includes(checkIn));
  return nights >= minimum && nights <= calendar.maxNights &&
    calendar.ranges.some(({ start, end }) => start <= checkIn && checkOut <= end);
}
