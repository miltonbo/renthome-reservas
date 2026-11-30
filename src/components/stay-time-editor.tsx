"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

export type StayTimeTarget = { propertyId: number } & ({ reservationId: number } | { platform: string; uid: string });
type Times = { arrival: string | null; departure: string | null; arrivalAsap: boolean };
type Schedule = Times & { defaultArrival: string; defaultDeparture: string; canPrioritizeArrival: boolean };
const habitual: Times = { arrival: null, departure: null, arrivalAsap: false };
const input = "min-h-11 w-full min-w-0 rounded-lg border border-[var(--line-2)] bg-[var(--bg-2)] px-2 text-sm disabled:opacity-65";

async function scheduleRequest(url: string, options: RequestInit): Promise<Schedule> {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "No se pudieron guardar o consultar los horarios.");
  return data;
}

export function StayTimeDialog({ target, propertyName, onClose }: { target: StayTimeTarget; propertyName?: string; onClose: () => void }) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const url = "/api/stay-schedule?" + new URLSearchParams({ propertyId: String(target.propertyId),
    ...("reservationId" in target ? { reservationId: String(target.reservationId) } : { platform: target.platform, uid: target.uid }),
  });
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [draft, setDraft] = useState<Times>(habitual);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void scheduleRequest(url, { signal: controller.signal, cache: "no-store" }).then((data) => {
      if (controller.signal.aborted) return;
      setSchedule(data);
      setDraft({ arrival: data.arrival, departure: data.departure, arrivalAsap: data.arrivalAsap });
      setError("");
    }).catch(() => {
      if (!controller.signal.aborted) setError("No se pudieron cargar los horarios.");
    });
    return () => controller.abort();
  }, [url, attempt]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!schedule || busy) return;
    setBusy(true);
    setError("");
    try {
      await scheduleRequest(url, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft),
      });
      dialog.current?.close();
    } catch (error) {
      setError(error instanceof Error ? error.message : "No se pudieron guardar los horarios.");
    } finally {
      setBusy(false);
    }
  }

  const unchanged = schedule && draft.arrival === schedule.arrival && draft.departure === schedule.departure
    && draft.arrivalAsap === schedule.arrivalAsap;
  return <dialog ref={dialog} onClose={onClose} onCancel={(event) => { if (busy) event.preventDefault(); }} aria-labelledby={title}
    className="fixed inset-x-0 bottom-0 top-auto m-0 max-h-[calc(100dvh-1rem)] w-full max-w-none overflow-y-auto rounded-t-2xl border border-[var(--line-2)] bg-[var(--bg)] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-[var(--ink)] backdrop:bg-black/55 sm:inset-0 sm:m-auto sm:w-[min(28rem,calc(100%-2rem))] sm:rounded-2xl sm:p-5">
    <header className="mb-4 flex items-start justify-between gap-3">
      <div>
        <h2 id={title} className="text-lg font-semibold">Modificar horarios</h2>
        {propertyName && <p className="mt-0.5 text-sm text-[var(--ink-2)]">{propertyName}</p>}
      </div>
      <button type="button" disabled={busy} onClick={() => dialog.current?.close()}
        className="min-h-11 rounded-lg border border-[var(--line-2)] px-3 text-sm font-semibold hover:bg-[var(--bg-3)] disabled:opacity-55">Cerrar</button>
    </header>
    <form onSubmit={save} className="space-y-3">
      {!schedule && !error && <p role="status" className="text-sm text-[var(--ink-2)]">Cargando horarios…</p>}
      {schedule && <>
        <div className="grid grid-cols-2 items-start gap-x-2 gap-y-2">
          <label className="min-w-0 space-y-1 text-xs font-medium"><span>Ingreso previsto</span>
            <input type="time" aria-label="Ingreso previsto" className={input}
              value={draft.arrivalAsap ? "" : draft.arrival ?? schedule.defaultArrival} disabled={busy || draft.arrivalAsap}
              onChange={(event) => setDraft({ ...draft, arrival: event.target.value || null })} />
            <span className="block font-normal text-[var(--ink-2)]">{draft.arrivalAsap ? "Sin hora fija" : "Habitual " + schedule.defaultArrival}</span>
          </label>
          <label className="min-w-0 space-y-1 text-xs font-medium"><span>Salida estimada</span>
            <input type="time" aria-label="Salida estimada" className={input} value={draft.departure ?? schedule.defaultDeparture} disabled={busy}
              onChange={(event) => setDraft({ ...draft, departure: event.target.value || null })} />
            <span className="block font-normal text-[var(--ink-2)]">Habitual {schedule.defaultDeparture}</span>
          </label>
          {schedule.canPrioritizeArrival && <label className="col-span-2 flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-[var(--line-2)] px-3 text-sm font-medium">
            <input type="checkbox" checked={draft.arrivalAsap} disabled={busy} className="size-4 shrink-0 accent-[var(--ink)]"
              onChange={(event) => setDraft({ ...draft, arrivalAsap: event.target.checked })} />
            Lo más antes posible
          </label>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" disabled={busy || Boolean(unchanged)}
            className="min-h-11 rounded-lg bg-[var(--ink)] px-3 text-sm font-semibold text-[var(--bg)] disabled:opacity-55">
            {busy ? "Guardando…" : "Guardar horarios"}
          </button>
          {(draft.arrival || draft.departure || draft.arrivalAsap) && <button type="button" disabled={busy} onClick={() => setDraft(habitual)}
            className="min-h-11 px-2 text-xs font-medium underline underline-offset-4">Usar horarios habituales</button>}
        </div>
      </>}
      {error && <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">{error}
        {!schedule && <button type="button" className="ml-2 min-h-11 underline" onClick={() => retry((value) => value + 1)}>Reintentar</button>}
      </p>}
    </form>
  </dialog>;
}
