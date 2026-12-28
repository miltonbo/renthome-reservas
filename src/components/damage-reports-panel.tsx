"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, Camera, Plus, X } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  damageAge, damagePaymentOptions, damageRepairOptions, damageReportHref, damageStatuses, maxDamageUploadBytes, type DamageReportItem,
} from "@/lib/damage-report";

type PropertyOption = { id: number; name: string };
type ReportData = { today: string; properties: PropertyOption[]; reports: DamageReportItem[]; siteRepairReminderIds: number[] };
const inputStyle = "min-h-11 w-full rounded-lg border border-[var(--line-2)] bg-[var(--bg-2)] px-3 py-2";
const control = `${inputStyle} text-sm`;
const action = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-[var(--brand-navy)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";
const secondary = "inline-flex min-h-10 items-center justify-center rounded-lg border border-[var(--line-2)] px-3 py-2 text-sm font-medium hover:bg-[var(--bg-3)] disabled:opacity-50";
const labelClass = "grid gap-1.5 text-sm font-medium";
const statusColor = {
  reported: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  in_progress: "bg-sky-500/15 text-sky-800 dark:text-sky-300",
  resolved: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300",
};
const dateLabel = (date: string) => date.slice(0, 10).split("-").reverse().join("/");
function stayLabel(guest: string | null, channel: string | null) {
  const platforms: Record<string, string> = { airbnb: "Airbnb", booking: "Booking.com", direct: "Directo", vrbo: "Vrbo" };
  if (!channel) return guest;
  return [guest && guest.toLowerCase() !== channel.toLowerCase() ? guest : null, platforms[channel] || channel].filter(Boolean).join(" · ");
}

async function requestDamage(url: string, init?: RequestInit) {
  const response = await fetch(url, init);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "La operación no se pudo completar.");
  return data;
}

export function DamageReportsPanel({ administrator, visible = true, onAccess }: {
  administrator: boolean; visible?: boolean; onAccess?: (allowed: boolean) => void;
}) {
  const searchParams = useSearchParams();
  const reportId = visible ? searchParams.get("report") : null;
  const [data, setData] = useState<ReportData | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [editing, setEditing] = useState<DamageReportItem | "new" | null>(null);
  const [remove, setRemove] = useState<DamageReportItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const requestVersion = useRef(0);
  const deleteConfirmation = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (remove) deleteConfirmation.current?.focus();
  }, [remove]);

  const refresh = useCallback(async () => {
    const version = ++requestVersion.current;
    try {
      const response = await fetch(visible ? "/api/damage-reports" : "/api/damage-reports?alerts=1", { cache: "no-store" });
      if (version !== requestVersion.current) return;
      if (response.status === 403 || response.status === 401) onAccess?.(false);
      if (!response.ok) throw new Error("No se pudieron cargar los reportes de daños.");
      const result: ReportData = await response.json();
      if (version !== requestVersion.current) return;
      onAccess?.(true);
      setData((previous) => visible ? result : { ...result, properties: previous?.properties || [] });
      setError("");
    } catch (failure) {
      if (version === requestVersion.current) setError((failure as Error).message);
    }
  }, [visible, onAccess]);

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(refresh, 15_000);
    const focus = () => void refresh();
    window.addEventListener("focus", focus);
    return () => { requestVersion.current++; window.clearInterval(interval); window.removeEventListener("focus", focus); };
  }, [refresh]);

  const reports = data?.reports || [];
  const unresolved = administrator && data ? reports
    .filter((report) => report.status !== "resolved")
    .map((report) => ({ report, days: damageAge(report.incidentDate, data.today) })) : [];
  const overdue = unresolved.filter(({ days }) => days >= 1);
  const red = overdue.some(({ days }) => days >= 3);
  const reminders = reports.filter((report) => data?.siteRepairReminderIds.includes(report.id));
  const filtered = reports.filter((item) => reportId ? String(item.id) === reportId : filter === "all" || item.status === filter);

  const deleteReport = async () => {
    if (!remove) return;
    setDeleting(true);
    try {
      await requestDamage(`/api/damage-reports?id=${remove.id}`, { method: "DELETE" });
      setRemove(null);
      await refresh();
    } catch (failure) { setError((failure as Error).message); }
    finally { setDeleting(false); }
  };

  return <>
    {!reportId && reminders.length > 0 && <ul className="mb-3 space-y-2" role="status">
      {reminders.map((report) => <li key={report.id} className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
        <strong>Hoy sale un huésped de {report.property.name}.</strong>{" "}
        Coordina la reparación del <Link href={damageReportHref(report.id)} className="font-semibold underline underline-offset-2">daño reportado</Link>.
      </li>)}
    </ul>}
    {!reportId && overdue.length > 0 && <DamageAlertBanner key={searchParams.toString()} count={overdue.length} red={red} showLink={!visible} />}
    {visible && <section className="mx-auto max-w-5xl space-y-4 pb-6">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-4">
        <div><h1 className="text-xl font-semibold">Reportes de daños</h1><p className="mt-1 text-sm text-[var(--ink-3)]">Daños e incidentes detectados en los departamentos.</p></div>
        {reportId ? <Link href="/dashboard?view=damage" className={secondary}>Ver todos los reportes</Link>
          : <button type="button" className={action} disabled={!data?.properties.length} onClick={() => setEditing("new")}><Plus size={17} aria-hidden /> Nuevo reporte</button>}
      </header>
      {error && <p role="alert" className="rounded-lg border border-red-400 bg-red-500/10 p-3 text-sm">{error}</p>}
      {editing && data && <ReportForm key={editing === "new" ? "new" : editing.id} report={editing === "new" ? undefined : editing} data={data} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await refresh(); }} />}
      {remove && <div ref={deleteConfirmation} tabIndex={-1} role="alertdialog" aria-label="Eliminar reporte" className="rounded-lg border border-red-400 bg-[var(--bg-2)] p-4">
        <p className="text-sm">¿Eliminar este reporte y sus evidencias?</p>
        <div className="mt-3 flex gap-2"><button type="button" className={secondary} disabled={deleting} onClick={() => setRemove(null)}>Cancelar</button><button type="button" className="rounded-lg bg-red-700 px-4 text-sm font-semibold text-white disabled:opacity-50" disabled={deleting} onClick={deleteReport}>Eliminar reporte</button></div>
      </div>}
      {data && !reportId && <label className="flex w-fit items-center gap-2 text-sm">Estado<select className={control} value={filter} onChange={(event) => setFilter(event.target.value)}>
        <option value="all">Todos</option>{Object.entries(damageStatuses).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select></label>}
      {!data && !error && <p className="text-sm text-[var(--ink-3)]">Cargando reportes…</p>}
      {data && !filtered.length && <p className="rounded-lg border border-[var(--line)] p-4 text-sm text-[var(--ink-3)]">{reportId ? "El reporte no está disponible." : "No hay reportes para este estado."}</p>}
      {filtered.map((report) => <article key={report.id} className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--bg-2)] p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div><h2 className="font-semibold">{report.property.name}</h2><p className="text-xs text-[var(--ink-3)]">{dateLabel(report.incidentDate)}{stayLabel(report.guestName, report.channel) ? ` · ${stayLabel(report.guestName, report.channel)}` : ""}</p></div>
          <span className={`rounded-full px-2 py-1 text-xs font-semibold ${statusColor[report.status]}`}>{damageStatuses[report.status]}</span>
        </div>
        <p className="whitespace-pre-wrap break-words text-[15px] leading-5">{report.description}</p>
        {report.siteRepairRequestedAt && <div className={`rounded-lg p-3 text-sm ${report.repairStatus === "pending" && report.siteRepairCheckoutDate ? statusColor.reported : statusColor.in_progress}`}>
          <p className="font-semibold">Reparación en sitio</p>
          {report.repairStatus === "pending" && <p>{report.siteRepairCheckoutDate
            ? `Salida confirmada · ${dateLabel(report.siteRepairCheckoutDate)} · Revisa la próxima entrada antes de enviar al personal.`
            : "Pendiente de confirmar la salida del huésped."}</p>}
          <p>{report.siteRepairAssignee ? `Responsable: ${report.siteRepairAssignee}` : "Personal por asignar"}</p>
        </div>}
        <Evidence report={report} />
        {administrator && <details className="rounded-lg border border-[var(--line)] p-3">
          <summary className="cursor-pointer text-sm font-semibold">Pago y reparación</summary>
          <ResolutionForm key={report.updatedAt} report={report} onSaved={refresh} />
        </details>}
        {report.canEdit && <div className="flex gap-2">
          <button type="button" className={secondary} onClick={() => { setRemove(null); setEditing(report); }}>Editar</button>
          <button type="button" className={secondary + " text-red-700 dark:text-red-300"} onClick={() => { setEditing(null); setRemove(report); }}>Eliminar</button>
        </div>}
      </article>)}
    </section>}
  </>;
}

function DamageAlertBanner({ count, red, showLink }: { count: number; red: boolean; showLink: boolean }) {
  const [dismissed, setDismissed] = useState(false);
  if (red && dismissed) return null;

  return <div className={`my-3 flex flex-wrap items-center gap-x-2 rounded-lg border px-3 py-2 text-sm ${red ? "border-red-400 bg-red-500/10 text-red-800 dark:text-red-200" : "border-amber-400 bg-amber-500/15 text-amber-900 dark:text-amber-200"}`}>
    <span role="status" className="flex min-w-0 flex-1 basis-44 items-center gap-2 font-semibold">
      <AlertTriangle size={18} className="shrink-0" aria-hidden />
      {count === 1 ? "Hay un reporte de daños sin resolver" : `Hay ${count} reportes de daños sin resolver`}
    </span>
    <div className="ml-auto flex shrink-0 items-center">
      {showLink && <Link href="/dashboard?view=damage" className="inline-flex min-h-11 items-center px-2 underline underline-offset-2">Ver reportes de daños</Link>}
      {red && <button type="button" aria-label="Cerrar aviso de daños" onClick={() => setDismissed(true)}
        className="inline-flex size-11 items-center justify-center rounded-md hover:bg-red-500/10 focus-visible:outline-2 focus-visible:outline-offset-2">
        <X size={18} aria-hidden />
      </button>}
    </div>
  </div>;
}

function ReportForm({ report, data, onClose, onSaved }: {
  report?: DamageReportItem; data: ReportData; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const [propertyId, setPropertyId] = useState(String(report?.propertyId || ""));
  const [date, setDate] = useState(report?.incidentDate || data.today);
  const [description, setDescription] = useState(report?.description || "");
  const [removed, setRemoved] = useState<string[]>([]);
  const [preview, setPreview] = useState<{ guestName: string | null; channel: string | null } | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    formRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!propertyId || !date) { setPreview(null); return; }
    const controller = new AbortController();
    setPreview(null);
    requestDamage(`/api/damage-reports?preview=1&propertyId=${propertyId}&date=${date}`, { signal: controller.signal })
      .then(setPreview).catch(() => {});
    return () => controller.abort();
  }, [date, propertyId]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (files.reduce((sum, file) => sum + file.size, 0) > maxDamageUploadBytes) { setError("Las evidencias deben ocupar hasta 18 MB en total."); return; }
    const form = new FormData();
    form.set("propertyId", propertyId);
    form.set("incidentDate", date);
    form.set("description", description);
    for (const file of files) form.append("evidence", file);
    for (const id of removed) form.append("remove", id);
    setBusy(true);
    setError("");
    try {
      await requestDamage(report ? `/api/damage-reports?id=${report.id}` : "/api/damage-reports", { method: report ? "PATCH" : "POST", body: form });
      await onSaved();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  };

  return <form ref={formRef} tabIndex={-1} onSubmit={submit} className="space-y-4 rounded-xl border border-[var(--line)] bg-[var(--bg-2)] p-4">
    <h2 className="font-semibold">{report ? "Editar reporte" : "Nuevo reporte de daño"}</h2>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className={labelClass}>Departamento<select required value={propertyId} onChange={(event) => setPropertyId(event.target.value)} className={control}>
        <option value="">Seleccionar</option>{data.properties.map((property) => <option key={property.id} value={property.id}>{property.name}</option>)}
      </select></label>
      <label className={labelClass}>Fecha del incidente<input required type="date" max={data.today} value={date} onChange={(event) => setDate(event.target.value)} className={control} /></label>
    </div>
    {preview && <p className="rounded-lg bg-[var(--bg-3)] p-3 text-sm">{stayLabel(preview.guestName, preview.channel) || "Sin reserva asociada para esa fecha."}</p>}
    <label className={labelClass}>Descripción<textarea required rows={4} maxLength={4000} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Indica qué encontraste y en qué parte del departamento." className={`${inputStyle} text-[15px] leading-5`} /></label>
    <div className="space-y-2">
      <label className={labelClass}><span className="flex items-center gap-2"><Camera size={17} aria-hidden /> Evidencias (opcional)</span>
        <input type="file" multiple accept="image/*,video/*" onChange={(event) => setFiles(Array.from(event.target.files || []))} className="text-sm file:mr-2 file:rounded-md file:border-0 file:bg-[var(--bg-3)] file:px-3 file:py-2" />
      </label>
      <p className="text-sm text-[var(--ink-3)]">Hasta 5 fotos y 1 video breve de hasta 30 segundos (18 MB por carga). Enfoca directamente el daño. Las evidencias se eliminan a los 6 meses.</p>
      {report?.evidence.map((file, index) => <label key={file.id} className="flex gap-2 text-sm">
        <input type="checkbox" checked={removed.includes(file.id)} onChange={(event) => setRemoved((prior) => event.target.checked ? [...prior, file.id] : prior.filter((id) => id !== file.id))} />
        Quitar {file.kind === "photo" ? "foto" : "video"} {index + 1}
      </label>)}
    </div>
    {error && <p role="alert" className="text-sm text-red-600 dark:text-red-300">{error}</p>}
    <div className="flex flex-wrap gap-2"><button type="submit" disabled={busy} className={action}>{busy ? "Guardando…" : "Guardar reporte"}</button><button type="button" disabled={busy} onClick={onClose} className={secondary}>Cancelar</button></div>
  </form>;
}

function Evidence({ report }: { report: DamageReportItem }) {
  if (!report.evidence.length) return null;
  return <div className="flex flex-wrap items-start gap-2">
    {report.evidence.map((file, index) => {
      const url = `/api/damage-reports/media/${file.id}`;
      if (file.status !== "ready") return <span key={file.id} className="rounded-lg bg-[var(--bg-3)] px-3 py-2 text-xs">{file.status === "failed" ? "El video no se pudo procesar. Puedes reemplazarlo." : "Procesando video…"}</span>;
      return file.kind === "video" ? <video key={file.id} controls playsInline preload="none" src={url} className="w-full max-w-xs rounded-lg bg-black" aria-label="Video del daño" />
        : <a key={file.id} href={url} target="_blank" rel="noreferrer" aria-label={`Abrir foto ${index + 1}`}>
          {/* Private images are served directly with the viewer's session. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img loading="lazy" src={url} alt={`Evidencia ${index + 1}`} className="size-20 rounded-lg border border-[var(--line)] object-cover" />
        </a>;
    })}
  </div>;
}

function ResolutionForm({ report, onSaved }: { report: DamageReportItem; onSaved: () => Promise<void> }) {
  const [payment, setPayment] = useState(report.paymentStatus || "pending");
  const [repair, setRepair] = useState(report.repairStatus || "pending");
  const [note, setNote] = useState(report.resolutionNote || "");
  const [siteRepair, setSiteRepair] = useState(Boolean(report.siteRepairRequestedAt));
  const [assignee, setAssignee] = useState(report.siteRepairAssignee || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const complete = payment !== "pending" && repair !== "pending";
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await requestDamage(`/api/damage-reports?id=${report.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paymentStatus: payment, repairStatus: repair, resolutionNote: note,
          ...(repair === "pending" && { siteRepair, siteRepairAssignee: assignee }),
        }),
      });
      await onSaved();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  };
  return <form className="mt-3 space-y-3" onSubmit={submit}>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className={labelClass}>Pago del huésped<select className={control} value={payment} onChange={(event) => setPayment(event.target.value as typeof payment)}>
        {Object.entries(damagePaymentOptions).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select></label>
      <label className={labelClass}>Reparación<select className={control} value={repair} onChange={(event) => setRepair(event.target.value as typeof repair)}>
        {Object.entries(damageRepairOptions).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select></label>
    </div>
    {repair === "pending" && <div className="space-y-2 rounded-lg border border-[var(--line)] p-3">
      <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={siteRepair} onChange={(event) => setSiteRepair(event.target.checked)} />
        Reparación en sitio · Avisar el día de la salida programada
      </label>
      {siteRepair && <label className={labelClass}>Técnico o responsable (opcional)
        <input className={control} maxLength={120} value={assignee} onChange={(event) => setAssignee(event.target.value)} />
      </label>}
    </div>}
    <label className={labelClass}>Nota de resolución (opcional)<textarea className={control} rows={2} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} /></label>
    {error && <p role="alert" className="text-sm text-red-600 dark:text-red-300">{error}</p>}
    <button type="submit" disabled={busy} className={action}>{busy ? "Guardando…" : complete ? "Marcar resuelto" : "Guardar avance"}</button>
  </form>;
}
