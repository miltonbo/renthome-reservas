"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Clock3 } from "lucide-react";
import { CleaningPersonPicker } from "@/components/cleaning-person-picker";
import { CleaningPriority, CleaningPriorityControls, type CleaningPerson, type CleaningPriorityTarget, type ManualCleaning } from "@/components/renthome-turnover-data";

const control = "min-h-11 min-w-0 rounded-lg border border-[var(--line-2)] bg-[var(--bg)] px-2.5 text-sm";
const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60";
const secondary = button + " border border-[var(--line-2)] hover:bg-[var(--bg-3)]";
const primary = button + " bg-[var(--ink)] text-[var(--bg)] hover:opacity-80";
const destructive = button + " border border-red-500/60 hover:bg-red-500/10";

export type ManualCleaningEditor = { id: string; item?: ManualCleaning };

async function saveManualCleaning(body: object): Promise<{ date: string }> {
  const response = await fetch("/api/renthome-turnovers/manual", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "No se pudo guardar la limpieza.");
  return data;
}

export function ManualCleaningDialog({ editor, date, today, properties, onClose, onSaved }: {
  editor: ManualCleaningEditor;
  date: string;
  today: string;
  properties: CleaningPerson[];
  onClose: () => void;
  onSaved: (date: string, message: string) => void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const item = editor.item;

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) {
      element.showModal();
      element.querySelector<HTMLElement>("select, input")?.focus();
    }
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const saved = await saveManualCleaning({
        action: item ? "reschedule" : "schedule", id: editor.id, updatedAt: item?.updatedAt,
        propertyId: item?.propertyId ?? Number(form.get("propertyId")), date: form.get("date"), time: form.get("time"),
      });
      dialog.current?.close();
      onSaved(saved.date, item ? "Limpieza reprogramada." : "Limpieza programada.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar la limpieza. Intenta de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} onClose={onClose} onCancel={(event) => { if (busy) event.preventDefault(); }} aria-labelledby={title}
    className="fixed inset-x-0 bottom-0 top-auto m-0 max-h-[calc(100dvh-1rem)] w-full max-w-none overflow-y-auto rounded-t-2xl border border-[var(--line-2)] bg-[var(--bg)] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-[var(--ink)] backdrop:bg-black/55 sm:inset-0 sm:m-auto sm:w-[min(28rem,calc(100%-2rem))] sm:rounded-2xl sm:p-5">
    <h2 id={title} className="mb-4 text-lg font-semibold">{item ? "Reprogramar limpieza" : "Programar limpieza"}</h2>
    <form onSubmit={submit} className="space-y-4">
      <fieldset disabled={busy} className="space-y-3">
        {item ? <div className="space-y-1 text-sm">
          <p className="font-semibold">{item.property.name}</p>
          {item.cleaner && <p className="text-[var(--ink-2)]">Asignada a {item.cleaner.name}</p>}
        </div> : <label className="grid gap-1 text-sm font-medium">Departamento
          <select name="propertyId" className={control} defaultValue="" required>
            <option value="" disabled>Selecciona un departamento</option>
            {properties.map((property) => <option key={property.id} value={property.id}>{property.name}</option>)}
          </select>
        </label>}
          <label className="grid min-w-0 gap-1 text-sm font-medium">Fecha de limpieza
            <input name="date" type="date" min={today} defaultValue={item?.date ?? (date >= today ? date : today)} className={control} required />
          </label>
          <label className="grid min-w-0 gap-1 text-sm font-medium">Hora programada
            <input name="time" type="time" defaultValue={item?.time ?? ""} className={control} required />
          </label>
      </fieldset>
      {error && <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={secondary} disabled={busy} onClick={() => dialog.current?.close()}>Cerrar</button>
        <button type="submit" className={primary} disabled={busy}>{busy ? "Guardando…" : item ? "Guardar cambios" : "Guardar limpieza"}</button>
      </div>
    </form>
  </dialog>;
}

export function RentHomeManualCleaningRow({ date, today, item, people, administrator, ready, refresh, onReschedule, priorityTarget, priorityBusy, onPriority }: {
  date: string;
  today: string;
  item: ManualCleaning;
  people: CleaningPerson[];
  administrator: boolean;
  ready: boolean;
  refresh: () => Promise<void>;
  onReschedule: (item: ManualCleaning) => void;
  priorityTarget?: CleaningPriorityTarget;
  priorityBusy: boolean;
  onPriority: (item: CleaningPriorityTarget, change: -1 | 1) => void;
}) {
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function save(body: object, success: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await saveManualCleaning(body);
      setConfirmCancel(false);
      await refresh();
      setMessage(success);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar la limpieza. Intenta de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  return <li className="space-y-2 py-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="font-semibold">{item.property.name}</p>
            <p className="mt-1 inline-flex items-center gap-1.5 text-sm tabular-nums text-[var(--ink-2)]">
              <Clock3 size={15} aria-hidden="true" /> {ready ? "Realizada" : "Limpieza durante la estadía"}
            </p>
            <p className="text-sm tabular-nums text-[var(--ink-2)]">{item.time
              ? <>Hora programada <time dateTime={item.time} className="font-semibold">{item.time}</time></>
              : "Sin hora programada"}</p>
            {priorityTarget && <div><CleaningPriority position={priorityTarget.position} total={priorityTarget.total} /></div>}
          </div>
          {administrator && !ready && <div className="flex flex-wrap gap-1.5">
            {priorityTarget && <CleaningPriorityControls target={priorityTarget} busy={busy || priorityBusy} onMove={onPriority} />}
            <button type="button" className={secondary} disabled={busy || priorityBusy} aria-haspopup="dialog" onClick={() => {
              onReschedule(item); setConfirmCancel(false); setError(""); setMessage("");
            }}>Reprogramar</button>
            <button type="button" className={secondary} disabled={busy || priorityBusy} onClick={() => {
              setConfirmCancel(true); setError(""); setMessage("");
            }}>Cancelar limpieza</button>
          </div>}
          {!administrator && date <= today && <button type="button" className={ready ? secondary : primary} disabled={busy}
            onClick={() => void save({ action: ready ? "reopen" : "complete", id: item.id, updatedAt: item.updatedAt },
              ready ? "Limpieza devuelta a pendientes." : "Limpieza marcada como realizada.")}>
            {ready ? "Volver a pendiente" : "Marcar realizada"}
          </button>}
        </div>
        {administrator && item.cleaner && <p className="text-sm text-[var(--ink-2)]">
          <strong>{ready ? "Realizada por" : "Asignada a"}</strong> {item.cleaner.name}
        </p>}
        {!administrator && <CleaningPersonPicker manualId={item.id} room={{ id: item.propertyId, cleaner: item.cleaner, readyAt: item.completedAt }}
          date={item.date} people={people} refresh={refresh} />}
        {confirmCancel && <div className="space-y-2 rounded-lg border border-red-500/40 p-3">
          <p className="text-sm">¿Cancelar la limpieza de {item.property.name}?</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={destructive} disabled={busy || priorityBusy}
              onClick={() => void save({ action: "cancel", id: item.id, updatedAt: item.updatedAt }, "Limpieza cancelada.")}>Confirmar cancelación</button>
            <button type="button" className={secondary} disabled={busy} onClick={() => setConfirmCancel(false)}>Mantener limpieza</button>
          </div>
        </div>}
        {error && <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">{error}</p>}
        {message && <p role="status" className="text-sm text-[var(--ink-2)]">{message}</p>}
      </li>;
}
