import { notFound } from "next/navigation";
import { RentHomeSite } from "@/components/renthome-site";
import { cache } from "react";
import type { Metadata } from "next";
import { rentHomePublishedListing } from "@/lib/renthome";
import { rentHomePublicOrigin } from "@/lib/renthome-public";

const getListing = cache(rentHomePublishedListing);

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const id = Number((await params).id);
  if (!Number.isSafeInteger(id) || id < 1) notFound();
  const listing = await getListing(id);
  if (!listing) notFound();
  const { title } = listing.details;
  const description = listing.details.description.replace(/\s+/g, " ").trim().slice(0, 155) || "Reserva tu estadía en Santa Cruz con RentHome Departamentos.";
  const url = `${rentHomePublicOrigin}/renthome/${id}`;
  const images = listing.photos[0] ? [{ url: `${rentHomePublicOrigin}/api/renthome/photos/${id}/${listing.photos[0]}`, alt: title }] : [];
  return {
    title: { absolute: title }, description, alternates: { canonical: url },
    openGraph: { title, description, url, type: "website", locale: "es_BO", siteName: "RentHome Departamentos", images },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

export default async function RentHomePropertyPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ checkIn?: string; checkOut?: string; guests?: string }>;
}) {
  const id = Number((await params).id);
  if (!Number.isSafeInteger(id) || id < 1 || !(await getListing(id))) notFound();
  return <RentHomeSite propertyId={id} initialDates={await searchParams} />;
}
