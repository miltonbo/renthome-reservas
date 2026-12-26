"use client";

import { useEffect, useRef, useState } from "react";
import { reportMoney, type DeclaredOwnerRate } from "@/lib/owner-report";

type ReviewRow = {
  id: number;
  name: string;
  platform: string;
  checkIn: string;
  checkOut: string;
  nights: number;
  nightlyPrice: number | null;
  totalPrice: number | null;
  priceCurrency: string;
  lodgingPaidBobMinor: number | null;
  ownerReportRate: DeclaredOwnerRate | null;
};

const channels: Record<string, string> = { airbnb: "Airbnb", booking: "Booking.com", direct: "Directo", vrbo: "Vrbo" };
const date = (key: string) => key.split("-").reverse().join("/");
const button = "min-h-11 rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50";
const secondary = `${button} border border-[var(--line-2)] text-[var(--ink-2)] hover:bg-[var(--bg-3)]`;
const primary = `${button} bg-[var(--brand-navy)] text-white`;
const rateText = (rate: DeclaredOwnerRate | null) => rate ? String(rate.nightlyMinor / 100) : "";
const rateCurrency = (row?: ReviewRow): "BOB" | "USD" =>
  (row?.ownerReportRate?.currency ?? (row?.lodgingPaidBobMinor != null ? "BOB" : row?.priceCurrency)) === "USD" ? "USD" : "BOB";

function Field({ label, value }: { label: string; value: string | number }) {
  return <div><dt className="text-xs text-[var(--ink-3)]">{label}</dt><dd className="mt-1 break-words text-sm font-semibold">{value}</dd></div>;
}

export function OwnerRateReview({ query, property, onClose, onComplete }: {
  query: string; property: string; onClose: () => void; onComplete: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<ReviewRow[] | null>(null);
  const [index, setIndex] = useState(0);
  const [input, setInput] = useState("");
  const [currency, setCurrency] = useState<"BOB" | "USD">("BOB");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const endpoint = `/api/reports/owner-rates?${query}`;
  const row = rows?.[index];

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || "No se pudieron cargar las reservas.");
      const data = await response.json() as { reservations: ReviewRow[] };
      setRows(data.reservations);
      setInput(rateText(data.reservations[0]?.ownerReportRate ?? null));
      setCurrency(rateCurrency(data.reservations[0]));
    }).catch((err: Error) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [endpoint, attempt]);

  const value = input.trim().replace(",", ".");
  const valid = !value || (/^\d+(?:\.\d{1,2})?$/.test(value) && Number(value) <= 1_000_000);
  const nightlyMinor = value && valid ? Math.round(Number(value) * 100) : null;

  async function move(delta: number) {
    if (!rows || saving) return;
    if (!row) { onComplete(); return; }
    if (!valid) { setError("Ingresa un monto mayor o igual a cero, con hasta dos decimales."); return; }
    setError("");
    let updated = rows;
    if (nightlyMinor !== (row.ownerReportRate?.nightlyMinor ?? null) ||
        (nightlyMinor !== null && currency !== row.ownerReportRate?.currency)) {
      setSaving(true);
      try {
        const response = await fetch(endpoint, {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reservationId: row.id, nightlyMinor, currency }),
        });
        const data = await response.json().catch(() => null);
        if (!response.ok || !data) throw new Error(data?.error || "No se pudo guardar la tarifa.");
        updated = rows.map((item) => item.id === row.id ? { ...item, ownerReportRate: data.rate } : item);
        setRows(updated);
      } catch (err) {
        setError(err instanceof Error ? err.message : "No se pudo guardar la tarifa.");
        return;
      } finally {
        setSaving(false);
      }
    }
    const next = index + delta;
    if (next >= updated.length) { onComplete(); return; }
    setIndex(next);
    setInput(rateText(updated[next].ownerReportRate));
    setCurrency(rateCurrency(updated[next]));
  }

  const paidBobMinor = row?.lodgingPaidBobMinor;
  const baselineTotal = paidBobMinor == null ? row?.totalPrice ?? null : paidBobMinor / 100;
  const baselineCurrency = paidBobMinor == null ? row?.priceCurrency ?? "BOB" : "BOB";
  const averageNightly = row?.nights && baselineTotal != null ? baselineTotal / row.nights : null;
  const baselineNightly = paidBobMinor == null ? row?.nightlyPrice ?? averageNightly : averageNightly;
  const summaryAmount = nightlyMinor === null ? baselineTotal : nightlyMinor * (row?.nights ?? 0) / 100;

  return <dialog ref={dialog} onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}
    aria-labelledby="owner-rate-title"
    className="m-auto max-h-[92dvh] w-[calc(100%-2rem)] max-w-[620px] overflow-y-auto rounded-2xl border border-[var(--line-2)] bg-[var(--bg)] p-5 text-[var(--ink)] shadow-2xl backdrop:bg-black/55 sm:p-6">
    <form onSubmit={(event) => { event.preventDefault(); void move(1); }}>
      <div className="flex items-start justify-between gap-4">
        <div><h3 id="owner-rate-title" className="text-lg font-semibold">Revisar tarifas del reporte</h3>
          <p className="mt-1 text-sm text-[var(--ink-3)]">{property}{row && ` · Reserva ${index + 1} de ${rows!.length}`}</p></div>
        <button type="button" aria-label="Cerrar revisión" disabled={saving} onClick={onClose} className="h-10 min-w-10 rounded-lg border border-[var(--line-2)] text-xl">×</button>
      </div>
      {!rows && !error && <p role="status" className="mt-5 text-sm">Cargando reservas…</p>}
      {rows?.length === 0 && <p className="mt-5 text-sm text-[var(--ink-3)]">Este período no tiene reservas para revisar.</p>}
      {row && <div className="mt-4 space-y-4">
        <dl className="grid grid-cols-2 gap-3"><Field label="Huésped o reserva" value={row.name} /><Field label="Canal" value={channels[row.platform] || row.platform} /></dl>
        <section className="rounded-xl border border-[var(--line)] bg-[var(--bg-2)] p-3">
          <h4 className="mb-2 text-xs font-semibold uppercase text-[var(--ink-3)]">Estadía</h4>
          <dl className="grid grid-cols-3 gap-2"><Field label="Ingreso" value={date(row.checkIn)} /><Field label="Salida" value={date(row.checkOut)} /><Field label="Noches" value={row.nights} /></dl>
        </section>
        <section className="rounded-xl border border-[var(--line)] bg-[var(--bg-2)] p-3">
          <h4 className="mb-2 text-xs font-semibold uppercase text-[var(--ink-3)]">{paidBobMinor == null ? "Importes de la reserva" : "Hospedaje cobrado en bolivianos"}</h4>
          <dl className="grid grid-cols-2 gap-3"><Field label="Precio por noche" value={baselineNightly == null ? "Sin precio" : reportMoney(baselineNightly, baselineCurrency)} /><Field label="Hospedaje total" value={baselineTotal == null ? "Sin precio" : reportMoney(baselineTotal, baselineCurrency)} /></dl>
        </section>
        <label className="block text-sm font-semibold" htmlFor="owner-declared-rate">Precio por noche declarado</label>
        <div className="-mt-2 flex items-center gap-3 rounded-lg border border-[var(--line-2)] px-3 focus-within:border-[var(--brand-navy)]">
          <input id="owner-declared-rate" key={row.id} autoFocus inputMode="decimal" disabled={saving} value={input}
            onChange={(event) => { setInput(event.target.value); setError(""); }} aria-describedby="declared-rate-help"
            placeholder={baselineNightly == null || currency !== baselineCurrency ? "" : baselineNightly.toLocaleString("es-BO", { maximumFractionDigits: 2 })}
            className="h-11 min-w-0 flex-1 bg-transparent outline-none" />
          <select aria-label="Moneda de la tarifa declarada" disabled={saving} value={currency}
            onChange={(event) => setCurrency(event.target.value === "USD" ? "USD" : "BOB")}
            className="h-9 rounded-md border border-[var(--line-2)] bg-[var(--bg-2)] px-2 text-sm">
            <option value="BOB">Bs</option>
            <option value="USD">USD</option>
          </select>
        </div>
        <p id="declared-rate-help" className="-mt-2 text-xs text-[var(--ink-3)]">Ingresa el monto en la moneda elegida. Si dejas el campo vacío, el reporte usa {paidBobMinor == null ? "los importes originales" : "el hospedaje cobrado en bolivianos"}. Los cambios se guardan al pasar de reserva.</p>
        <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-xl bg-[var(--brand-orange-soft)] p-3 text-sm">
          <span>Hospedaje para el reporte</span><strong>{!valid || summaryAmount == null ? "—" : reportMoney(summaryAmount, nightlyMinor === null ? baselineCurrency : currency)}</strong>
        </div>
      </div>}
      {error && <p role="alert" className="mt-4 text-sm text-red-600">{error}</p>}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button type="button" disabled={saving} className={`mr-auto ${secondary}`} onClick={onClose}>Cancelar</button>
        {row && index > 0 && <button type="button" disabled={saving} onClick={() => void move(-1)} className={secondary}>Anterior</button>}
        {rows ? <button type="submit" className={primary} disabled={saving}>{saving ? "Guardando…" : row && index + 1 < rows.length ? "Siguiente reserva" : "Continuar a la descarga"}</button>
          : error && <button type="button" className={primary} onClick={() => { setError(""); setAttempt(attempt + 1); }}>Volver a intentar</button>}
      </div>
    </form>
  </dialog>;
}
