"use client";

import { useEffect, useState } from "react";
import type { CleaningReportPeriod } from "@/lib/renthome-cleaning-report";

type Report = {
  date: string; start: string; end: string; total: number; unassigned: number; properties: number;
  people: { id: number; name: string; cleanings: number; properties: number }[];
  detail: { key: string; manual: boolean; propertyId: number; plannedDate: string; property: string; completedAt: string;
    cleaner: { id: number; name: string } | null }[];
};

const day = new Intl.DateTimeFormat("es-BO", { dateStyle: "medium", timeZone: "UTC" });
const timestamp = new Intl.DateTimeFormat("es-BO", { dateStyle: "medium", timeStyle: "short", timeZone: "America/La_Paz" });
const control = "min-h-11 rounded-lg border border-[var(--line-2)] bg-[var(--bg-2)] px-3 text-sm";

export default function CleaningReportPage() {
  const [period, setPeriod] = useState<CleaningReportPeriod>("week");
  const [date, setDate] = useState("");
  const [result, setResult] = useState<{ key: string; report: Report }>();
  const [error, setError] = useState<{ key: string; text: string }>();
  const [revision, setRevision] = useState(0);
  const key = [period, date, revision].join("|");

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ period });
    if (date) params.set("date", date);
    void (async () => {
      try {
        const response = await fetch("/api/admin/renthome-cleaning-report?" + params, { signal: controller.signal, cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "No se pudo cargar el informe.");
        if (!controller.signal.aborted) setResult({ key, report: data });
      } catch (error) {
        if (!controller.signal.aborted) setError({ key, text: error instanceof Error ? error.message : "No se pudo cargar el informe." });
      }
    })();
    return () => controller.abort();
  }, [date, key, period]);

  const report = result?.key === key ? result.report : undefined;
  const message = error?.key === key ? error.text : undefined;
  const lastDay = report ? new Date(new Date(report.end + "T00:00:00Z").getTime() - 86_400_000) : null;

  return <div className="mx-auto max-w-5xl space-y-6 text-[var(--ink)]">
    <header>
      <h1 className="text-2xl font-bold tracking-tight">Informe de limpiezas</h1>
      <p className="mt-1 text-sm text-[var(--ink-2)]">RentHome Departamentos · por fecha en que se completó la limpieza</p>
    </header>
    <div className="flex flex-wrap items-end gap-3">
      <div className="grid gap-1 text-sm font-medium">
        <label htmlFor="cleaning-report-period">Periodo</label>
        <select id="cleaning-report-period" value={period} className={control} onChange={(event) => setPeriod(event.target.value === "month" ? "month" : "week")}>
          <option value="week">Semanal</option>
          <option value="month">Mensual</option>
        </select>
      </div>
      <label className="grid gap-1 text-sm font-medium">Fecha de referencia
        <input type="date" value={date || result?.report.date || ""} className={control} onChange={(event) => setDate(event.target.value)} />
      </label>
      <button type="button" className={control + " font-medium hover:bg-[var(--bg-3)]"}
        onClick={() => { setDate(""); setRevision((value) => value + 1); }}>Periodo actual</button>
    </div>
    {message && <div role="alert" className="rounded-lg border border-[var(--line-2)] p-3 text-sm">
      <p>{message}</p>
      <button type="button" className="min-h-11 underline underline-offset-4" onClick={() => setRevision((value) => value + 1)}>Reintentar</button>
    </div>}
    {!report && !message && <p role="status" className="text-sm text-[var(--ink-2)]">Cargando informe…</p>}
    {report && lastDay && <>
      <section aria-labelledby="cleaning-period" className="rounded-xl border border-[var(--line-2)] bg-[var(--bg-2)]">
        <header className="border-b border-[var(--line-2)] p-4">
          <h2 id="cleaning-period" className="font-semibold">{day.format(new Date(report.start + "T00:00:00Z"))} al {day.format(lastDay)}</h2>
          <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm tabular-nums">
            <div><dt className="inline text-[var(--ink-2)]">Completadas </dt><dd className="inline font-semibold">{report.total}</dd></div>
            <div><dt className="inline text-[var(--ink-2)]">Personas </dt><dd className="inline font-semibold">{report.people.length}</dd></div>
            <div><dt className="inline text-[var(--ink-2)]">Departamentos </dt><dd className="inline font-semibold">{report.properties}</dd></div>
            <div><dt className="inline text-[var(--ink-2)]">Sin responsable </dt><dd className="inline font-semibold">{report.unassigned}</dd></div>
          </dl>
        </header>
        {report.people.length > 0 ? <table className="w-full table-fixed text-left text-sm">
          <thead className="text-[var(--ink-2)]"><tr>
            <th scope="col" className="w-1/2 px-3 py-2 sm:px-4">Persona</th>
            <th scope="col" className="px-2 py-2 text-right">Limpiezas</th>
            <th scope="col" className="break-words px-2 py-2 text-right sm:px-4">Deptos.</th>
          </tr></thead>
          <tbody>{report.people.map((person) => <tr key={person.id} className="border-t border-[var(--line-2)]">
            <th scope="row" className="break-words px-3 py-2 font-medium sm:px-4">{person.name}</th>
            <td className="px-2 py-2 text-right font-semibold tabular-nums">{person.cleanings}</td>
            <td className="px-2 py-2 text-right tabular-nums sm:px-4">{person.properties}</td>
          </tr>)}</tbody>
        </table> : <p className="p-4 text-sm text-[var(--ink-2)]">
          {report.total ? "Las limpiezas de este periodo todavía no tienen responsable registrado." : "No hay limpiezas completadas en este periodo."}
        </p>}
      </section>
      {report.detail.length > 0 && <section aria-labelledby="cleaning-detail">
        <h2 id="cleaning-detail" className="mb-2 font-semibold">Detalle de limpiezas completadas</h2>
        <ul className="divide-y divide-[var(--line-2)] border-y border-[var(--line-2)] text-sm">
          {report.detail.map((row) => <li key={row.key}
            className="grid gap-0.5 py-2.5 sm:grid-cols-[1fr_1fr_auto] sm:gap-3">
            <span className="break-words font-medium">{row.property}{row.manual && <span className="ml-2 text-xs font-normal text-[var(--ink-2)]">Limpieza manual</span>}</span>
            <span className="break-words text-[var(--ink-2)]">{row.cleaner?.name ?? "Sin responsable registrado"}</span>
            <time dateTime={row.completedAt} className="tabular-nums text-[var(--ink-2)]">{timestamp.format(new Date(row.completedAt))}</time>
          </li>)}
        </ul>
      </section>}
    </>}
  </div>;
}
