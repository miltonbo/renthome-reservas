import { isAvailabilityBlockSummary } from "@/lib/calendar-event-kind";

export function parkingStayGuestName(name: string | null | undefined, platform: string) {
  const label = name?.trim() ?? "";
  if (platform.toLowerCase() === "airbnb" && (
    !label || /^(reserved|reservado|reservada|airbnb|airbnb guest)$/i.test(label) || isAvailabilityBlockSummary(label)
  )) return "Airbnb";
  return label;
}

export type ParkingStayOption = {
  key: string;
  name: string;
  propertyName: string;
  checkIn: string;
  checkOut: string;
};

export function parkingStayReference(stay: { parkingForReservationId?: number | null; parkingForCalendarEventId?: number | null }) {
  if (stay.parkingForReservationId) return `reservation:${stay.parkingForReservationId}`;
  if (stay.parkingForCalendarEventId) return `airbnb:${stay.parkingForCalendarEventId}`;
  return "";
}

export function formatParkingStayDate(date: string) {
  return date.split("-").reverse().join("/");
}

export function matchesParkingStay(option: ParkingStayOption, query: string) {
  const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const dates = [option.checkIn, option.checkOut].flatMap((date) => {
    const formatted = formatParkingStayDate(date);
    const unpadded = formatted.split("/").map(Number).join("/");
    return [date, formatted, unpadded, formatted.replaceAll("/", "-"), unpadded.replaceAll("/", "-")];
  });
  const searchable = normalize([option.name, option.propertyName, ...dates].join(" "));
  return normalize(query).trim().split(/\s+/).every((token) => searchable.includes(token));
}
