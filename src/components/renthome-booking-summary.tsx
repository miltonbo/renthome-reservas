import Image from "next/image";
import Link from "next/link";
import { MessageCircle } from "lucide-react";
import { rentHomeLaunchPercent, rentHomeMoney, rentHomeWhatsApp } from "@/lib/renthome-public";

export function RentHomeBrand() {
  return <Link href="/renthome" className="inline-flex shrink-0 items-center gap-2" aria-label="RentHome Departamentos, inicio">
    <Image src="/brand/renthome-mark.png" alt="" width={44} height={44} unoptimized className="size-10 rounded-lg sm:size-11" />
    <span className="flex flex-col">
      <span className="text-[1.58rem] font-extrabold leading-none tracking-[-.04em]">Rent<span className="text-[#985313]">Home</span></span>
      <span className="mt-1 text-[10px] font-extrabold uppercase tracking-[.13em] text-[var(--rh-muted)]">Departamentos</span>
    </span>
  </Link>;
}

export function RentHomeWhatsAppLink({ children }: { children: string }) {
  return <a href={rentHomeWhatsApp} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--rh-line)] px-3 py-1.5 text-sm font-bold text-[var(--rh-brand)] hover:bg-[var(--rh-tint)]">
    <MessageCircle size={17} className="shrink-0" aria-hidden /> {children}
  </a>;
}

export function RentHomeConditions() {
  return <dl className="space-y-2 text-sm text-[var(--rh-muted)]">
    <div><dt className="inline font-bold text-[var(--rh-ink)]">Limpieza.</dt> <dd className="inline">La limpieza al final de tu estadía está incluida.</dd></div>
    <div><dt className="inline font-bold text-[var(--rh-ink)]">Pago.</dt> <dd className="inline">QR o transferencia. Para confirmar, se abona una noche por adelantado. Pagas el saldo al llegar.</dd></div>
    <div><dt className="inline font-bold text-[var(--rh-ink)]">Cancelación.</dt> <dd className="inline">Sin recargo hasta un día antes del check-in.</dd></div>
    <div><dt className="inline font-bold text-[var(--rh-ink)]">Documentos.</dt> <dd className="inline">Ten a mano tu documento de identidad y confirma por WhatsApp qué documentos presentar al llegar.</dd></div>
  </dl>;
}

export function RentHomeNightlyBreakdown({ totalMinor, nights }: { totalMinor: number; nights: number }) {
  if (nights < 1) return null;
  const evenlyDivided = totalMinor % nights === 0;
  return <span className="text-sm text-[var(--rh-muted)] tabular-nums">
    {rentHomeMoney(totalMinor / nights)}{nights > 1 && " promedio por noche"} × {nights} {nights === 1 ? "noche" : "noches"}
    {!evenlyDivided && <span className="sr-only">. El promedio está redondeado.</span>}
  </span>;
}

export function RentHomeTotal({ totalMinor, launchSavingsMinor, savingsMinor = 0 }: { totalMinor: number; launchSavingsMinor: number; savingsMinor?: number }) {
  const undiscounted = totalMinor + launchSavingsMinor + savingsMinor;
  const fullLaunchDiscount = Math.abs(launchSavingsMinor - Math.round((totalMinor + launchSavingsMinor) * rentHomeLaunchPercent / 100)) <= 1;
  return <div className="space-y-1 tabular-nums">
    <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
      {undiscounted > totalMinor && <del className="text-[var(--rh-muted)]"><span className="sr-only">Sin descuento </span>{rentHomeMoney(undiscounted)}</del>}
      <strong className="text-xl font-extrabold text-[var(--rh-ink)]">{rentHomeMoney(totalMinor)}</strong> total
    </p>
    {launchSavingsMinor > 0 && <p className="text-sm font-bold text-emerald-800">Ahorras {rentHomeMoney(launchSavingsMinor)} ({fullLaunchDiscount ? `${rentHomeLaunchPercent} % lanzamiento` : "descuento de lanzamiento"})</p>}
  </div>;
}
