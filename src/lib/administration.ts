import { prisma } from "@/lib/prisma";

type StaySegment = {
  id: number;
  propertyId: number;
  extensionOfId: number | null;
  checkOut: Date;
  platform: string;
  linkedEventPlatform: string | null;
  linkedEventUid: string | null;
  extensionOf: { platform: string; linkedEventPlatform: string | null; linkedEventUid: string | null } | null;
};

export function administrationCheckouts(
  segments: StaySegment[],
  from: Date,
  toExclusive: Date,
  today: string,
) {
  const finalSegments = new Map<string, StaySegment>();
  for (const segment of segments) {
    const source = segment.linkedEventUid ? segment : segment.extensionOf;
    const family = source?.linkedEventUid
      ? JSON.stringify([segment.propertyId, source.linkedEventPlatform || source.platform, source.linkedEventUid])
      : JSON.stringify([segment.propertyId, segment.extensionOfId ?? segment.id]);
    const previous = finalSegments.get(family);
    if (!previous || previous.checkOut < segment.checkOut ||
        (previous.checkOut.getTime() === segment.checkOut.getTime() && previous.id < segment.id)) {
      finalSegments.set(family, segment);
    }
  }
  return [...finalSegments.values()]
    .filter(({ checkOut }) => checkOut >= from && checkOut < toExclusive && checkOut.toISOString().slice(0, 10) <= today)
    .sort((a, b) => a.checkOut.getTime() - b.checkOut.getTime() || a.id - b.id);
}

export async function loadAdministrationCheckouts(
  propertyIds: number[],
  from: Date,
  toExclusive: Date,
) {
  if (!propertyIds.length) return [];
  const source = { platform: true, linkedEventPlatform: true, linkedEventUid: true } as const;
  // A later extension can move the cleaning into the next reporting period.
  const segments = await prisma.reservation.findMany({
    where: { propertyId: { in: propertyIds }, status: "confirmed", checkOut: { gte: from } },
    select: { id: true, propertyId: true, extensionOfId: true, checkOut: true,
      ...source, extensionOf: { select: source } },
  });
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/La_Paz", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return administrationCheckouts(segments, from, toExclusive, today);
}
