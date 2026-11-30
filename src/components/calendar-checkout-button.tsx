"use client";

import { useEffect, useState } from "react";
import { CircleCheck } from "lucide-react";
import { updateRentHomeTurnover } from "@/components/renthome-turnover-data";
import type { CheckoutStay } from "@/lib/renthome-turnover-checkout";

type CheckoutState = "pending" | "confirmed" | "ready" | "unavailable";

export function CalendarCheckoutButton({ propertyId, date, stay }: { propertyId: number; date: string; stay: CheckoutStay }) {
  const query = new URLSearchParams({ checkoutProperty: String(propertyId), date,
    ...("reservationId" in stay ? { reservationId: String(stay.reservationId) } : { platform: stay.platform, uid: stay.uid }),
  }).toString();
  const [state, setState] = useState<CheckoutState>("unavailable");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/renthome-turnovers?" + query, { cache: "no-store", signal: controller.signal }).then(async (response) => {
      if (!response.ok) return;
      const { state } = await response.json();
      if (!controller.signal.aborted) setState(state);
    }).catch(() => {});
    return () => controller.abort();
  }, [query]);

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await updateRentHomeTurnover(propertyId, date, "checkout", stay);
      setState("confirmed");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo confirmar la salida.");
    } finally {
      setBusy(false);
    }
  }

  if (state === "unavailable") return null;
  if (state === "confirmed" || state === "ready") return <span role="status" className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-emerald-500/55 bg-emerald-500/12 px-3 text-sm font-semibold">
    <CircleCheck size={16} aria-hidden="true" /> {state === "confirmed" ? "Salida confirmada" : "Limpieza terminada"}
  </span>;
  return <>
    <button type="button" disabled={busy} onClick={() => void confirm()}
      className="min-h-11 rounded-lg border border-emerald-500/55 px-3 text-sm font-semibold hover:bg-emerald-500/12 disabled:opacity-55">
      {busy ? "Confirmando…" : "Confirmar salida"}
    </button>
    {error && <p role="alert" className="basis-full text-sm font-medium text-red-700 dark:text-red-300">{error}</p>}
  </>;
}
