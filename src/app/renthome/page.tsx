import { RentHomeSite } from "@/components/renthome-site";
import { rentHomeServedGuestCount } from "@/lib/renthome";

export const metadata = {
  title: "RentHome Departamentos · Santa Cruz de la Sierra",
  description: "Departamentos amoblados para estadías cortas en Santa Cruz de la Sierra.",
};

export default async function RentHomePage({ searchParams }: {
  searchParams: Promise<{ checkIn?: string; checkOut?: string; guests?: string }>;
}) {
  const [initialDates, servedGuests] = await Promise.all([searchParams, rentHomeServedGuestCount()]);
  return <RentHomeSite initialDates={initialDates} servedGuests={servedGuests} />;
}
