"use client";

import { useState, type FormEvent } from "react";
import type { Property } from "@/lib/types";

const control = "mt-1 h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-navy)]";
const numberFormat = new Intl.NumberFormat("es-BO", { maximumFractionDigits: 2 });
const name = (person?: string) => person === "milton" ? "Milton" : "Deysi";

export function PropertyAdministrationPanel({ property, onSaved, editable }: {
  property: Property;
  onSaved: () => void | Promise<void>;
  editable: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const contract = property.financialModel === "owner_fee";

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/api/properties/${property.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ administration: {
          beneficiary: fields.get("administrator"),
          feeBps: Math.round(Number(fields.get("percentage")) * 100),
          cleaningMinor: Math.round(Number(fields.get("cleaning")) * 100),
          cleaningCurrency: fields.get("cleaningCurrency"),
          laundryMinor: Math.round(Number(fields.get("laundry")) * 100),
        } }),
      });
      if (!response.ok) {
        const { error: message } = await response.json().catch(() => ({}));
        setError(message || "No se pudo guardar el contrato. Vuelve a intentarlo.");
        return;
      }
      await onSaved();
      setEditing(false);
      setSaved(true);
    } catch {
      setError("No se pudo actualizar el contrato. Vuelve a intentarlo.");
    } finally {
      setSaving(false);
    }
  }

  return <section className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-4 sm:p-5" aria-labelledby="property-administration-title">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 id="property-administration-title" className="font-semibold">Administración del alojamiento</h2>
        <p className="mt-1 text-sm text-[var(--ink-3)]">{contract ? "Contrato con propietario" : "Reparto entre operadores"}</p>
      </div>
      {editable && !editing && <button type="button" className="rounded-lg border border-[var(--line)] px-3 py-2 text-sm font-semibold hover:bg-[var(--bg-3)]" onClick={() => { setSaved(false); setEditing(true); }}>
        {contract ? "Editar contrato" : "Configurar contrato"}
      </button>}
    </div>
    {editing ? <form className="mt-4 space-y-4" onSubmit={save}>
      <fieldset disabled={saving} className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <label className="text-sm">Administrador<select name="administrator" className={control} defaultValue={contract ? property.managementBeneficiary : property.financialOperator ?? "milton"}>
          <option value="milton">Milton</option><option value="deysi">Deysi</option>
        </select></label>
        <label className="text-sm">Comisión (%)<input className={control} name="percentage" type="number" defaultValue={(property.managementFeeBps ?? 0) / 100} min="0" max="100" step="0.01" required /></label>
        <div className="text-sm"><label htmlFor="administration-cleaning">Limpieza</label><div className="flex gap-1">
          <select className={`${control} max-w-20`} name="cleaningCurrency" aria-label="Moneda de limpieza" defaultValue={property.managementFixedFeeCurrency ?? "BOB"}><option value="BOB">Bs</option><option value="USD">USD</option></select>
          <input id="administration-cleaning" className={`${control} min-w-0`} name="cleaning" type="number" defaultValue={(property.managementFixedFeeMinor ?? 0) / 100} min="0" step="0.01" required />
        </div></div>
        <label className="text-sm">Lavandería adicional (Bs)<input className={control} name="laundry" type="number" defaultValue={(property.managementLaundryFeeMinor ?? 0) / 100} min="0" step="0.01" required /></label>
      </fieldset>
      <p className="text-sm text-[var(--ink-3)]">Los reportes usan este contrato para todo el historial. Los servicios se cobran al final de cada estadía.</p>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={saving} className="rounded-lg bg-[var(--brand-navy)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">{saving ? "Guardando…" : "Guardar contrato"}</button>
        <button type="button" disabled={saving} onClick={() => { setEditing(false); setError(""); }} className="rounded-lg border border-[var(--line)] px-3 py-2 text-sm">Cancelar</button>
      </div>
    </form> : <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-[var(--line)] pt-4 text-sm sm:grid-cols-4">
      <div><dt className="text-[var(--ink-3)]">{contract ? "Administrador" : "Operador"}</dt><dd className="font-semibold">{name(contract ? property.managementBeneficiary : property.financialOperator ?? "milton")}</dd></div>
      {contract && <>
        <div><dt className="text-[var(--ink-3)]">Comisión</dt><dd className="font-semibold">{numberFormat.format((property.managementFeeBps ?? 0) / 100)}%</dd></div>
        <div><dt className="text-[var(--ink-3)]">Limpieza por salida final</dt><dd className="font-semibold">{property.managementFixedFeeCurrency === "USD" ? "USD" : "Bs"} {numberFormat.format((property.managementFixedFeeMinor ?? 0) / 100)}</dd></div>
        <div><dt className="text-[var(--ink-3)]">Lavandería adicional</dt><dd className="font-semibold">Bs {numberFormat.format((property.managementLaundryFeeMinor ?? 0) / 100)}</dd></div>
      </>}
    </dl>}
    {saved && <p role="status" className="mt-3 text-sm text-[var(--ink-3)]">Contrato guardado.</p>}
  </section>;
}
