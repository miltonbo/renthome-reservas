"use client";

import { useRef, useState, type ReactNode } from "react";
import { CalendarPlus, ChevronLeft, ChevronRight, CircleCheck, Clock3, Copy, DoorOpen, ListChecks, LogOut } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { RentHomePushControl } from "@/components/renthome-push-control";
import { CleaningPersonPicker } from "@/components/cleaning-person-picker";
import { ManualCleaningDialog, RentHomeManualCleaningRow, type ManualCleaningEditor } from "@/components/renthome-manual-cleanings";
import { arrivalOnDate, canClean, cleaningAgendaKey, CleaningPriority, CleaningPriorityControls, formatTurnoverCopy, sortCleaningAgenda, turnoverChannelName, updateCleaningPriority, useRentHomeTurnovers, type CleaningPriorityTarget, type Turnover, type TurnoverGuest } from "@/components/renthome-turnover-data";
import { pendingCleaningOrder } from "@/lib/cleaning-agenda-order";
import { canConfirmTurnoverCheckout } from "@/lib/renthome-turnover-checkout";
import { stayChannelColors } from "@/lib/channel-colors";

type View = "cleaning" | "ready" | "arrivals" | "departures";
const clock = new Intl.DateTimeFormat("es-BO", { timeZone: "America/La_Paz", hour: "2-digit", minute: "2-digit", hour12: false });
const calendar = new Intl.DateTimeFormat("es-BO", { dateStyle: "full", timeZone: "UTC" });
const arrivalDay = new Intl.DateTimeFormat("es-BO", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const button = "inline-flex min-h-11 items-center justify-center rounded-lg px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60";
const borderButton = button + " border border-[var(--line-2)] hover:bg-[var(--bg-3)]";
const primaryButton = button + " bg-[var(--brand-navy)] text-white hover:opacity-90";

function moveDate(date: string, days: number) {
  const target = new Date(date + "T00:00:00Z");
  target.setUTCDate(target.getUTCDate() + days);
  return Number.isFinite(target.getTime()) ? target.toISOString().slice(0, 10) : "";
}

function datedHeading(label: string, date: string, today: string, relativePrefix = " ") {
  if (date === today) return label + relativePrefix + "hoy";
  if (date === moveDate(today, 1)) return label + relativePrefix + "mañana";
  return label + " del " + arrivalDay.format(new Date(date + "T00:00:00Z")).replace(",", "");
}

function GuestName({ guest, propertyId }: { guest: TurnoverGuest; propertyId: number }) {
  return guest.reservationId && guest.guestName
    ? <Link href={"/dashboard?view=guests&property=" + propertyId + "&reservation=" + guest.reservationId}
        className="break-words font-semibold underline decoration-[var(--line-2)] underline-offset-4 hover:decoration-current">{guest.guestName}</Link>
    : <span className="font-semibold">{guest.guestName || "Huésped sin registrar"}</span>;
}

function GuestChannel({ channel }: { channel: string }) {
  const color = stayChannelColors[channel];
  return <span className="rounded-full border border-[var(--line-2)] px-2 py-0.5 text-xs font-semibold"
    style={color ? { borderColor: color, backgroundColor: color + "20" } : undefined}>{turnoverChannelName(channel)}</span>;
}

function GuestMovement({ label, guest, propertyId, detail }: { label: string; guest: TurnoverGuest; propertyId: number; detail: string }) {
  return <div className="space-y-0.5">
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1.5 text-sm">
      <span className="font-medium text-[var(--ink-2)]">{label}</span>
      <GuestName guest={guest} propertyId={propertyId} />
      <GuestChannel channel={guest.channel} />
    </div>
    <p className="text-sm tabular-nums text-[var(--ink-2)]">{detail}</p>
  </div>;
}

function departureLabel(row: Turnover) {
  return row.checkoutAt ? "Salida confirmada a las " + clock.format(new Date(row.checkoutAt))
    : row.readyAt ? "Limpieza terminada"
    : "Salida por confirmar";
}

export function RentHomeTurnoverBoard({ administrator = false, fallback }: { administrator?: boolean; fallback?: ReactNode }) {
  const params = useSearchParams();
  const router = useRouter();
  const date = params.get("turnoverDate") ?? "";
  const requested = params.get("turnoverTab");
  const view: View = requested === "ready" || requested === "arrivals" || (administrator && requested === "departures") ? requested : "cleaning";
  const [copy, setCopy] = useState<{ date: string; error: boolean } | null>(null);
  const [readyDetails, setReadyDetails] = useState<string | null>(null);
  const [manualEditor, setManualEditor] = useState<ManualCleaningEditor>();
  const [manualFeedback, setManualFeedback] = useState<{ date: string; message: string }>();
  const priorityRequest = useRef(false);
  const [priorityBusy, setPriorityBusy] = useState(false);
  const [priorityFeedback, setPriorityFeedback] = useState<{ date: string; message: string; error?: boolean }>();
  const { current, denied, error, status, saving, refresh, mark } = useRentHomeTurnovers(date);
  const selectedDate = date || current?.date || "";
  const cleanings = current?.rows.filter((room) => room.scheduled || room.readyAt || (room.checkoutAt && !room.departure)) ?? [];
  const pending = cleanings.filter((room) => !room.readyAt);
  const ready = cleanings.filter((room) => room.readyAt);
  const manualCleanings = current?.manualCleanings ?? [];
  const manualPending = manualCleanings.filter((item) => !item.completedAt);
  const manualReady = manualCleanings.filter((item) => item.completedAt);
  const order = pendingCleaningOrder(pending, manualPending, current?.priorityOrder);
  const priorityByKey = new Map(order.map((key, index) => [key, index + 1]));
  const agenda = view === "ready" ? sortCleaningAgenda(ready, manualReady) : sortCleaningAgenda(pending, manualPending, order);
  const cleaningCount = cleanings.length + manualCleanings.length;
  const departures = administrator ? current?.rows.filter((room) => room.departure)
    .sort((a, b) => Number(Boolean(a.checkoutAt || a.readyAt)) - Number(Boolean(b.checkoutAt || b.readyAt))
      || a.name.localeCompare(b.name, "es")) ?? [] : [];
  const arrivals = current?.rows.filter((room) => room.nextArrival?.date === current.date)
    .sort((a, b) => a.name.localeCompare(b.name, "es")) ?? [];
  const tabs = [
    { id: "cleaning", label: "Limpiezas", icon: ListChecks, count: pending.length + manualPending.length, selected: "border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)]" },
    { id: "ready", label: "Listos", icon: CircleCheck, count: ready.length + manualReady.length, selected: "border-emerald-500/60 bg-emerald-500/15 text-[var(--ink)]" },
    { id: "arrivals", label: "Ingresos", icon: DoorOpen, count: arrivals.length, selected: "border-sky-500/60 bg-sky-500/15 text-[var(--ink)]" },
    { id: "departures", label: "Salidas", icon: LogOut, count: departures.length, selected: "border-amber-500/60 bg-amber-500/15 text-[var(--ink)]" },
  ] as const;

  function checkoutButton(row: Turnover) {
    if (!administrator || !current || current.date > current.checkoutThrough || row.readyAt
      || (!row.checkoutAt && (!canConfirmTurnoverCheckout(row) || (current.date > current.today && !row.departure)))) return null;
    return <button type="button" disabled={saving !== null || priorityBusy} className={row.checkoutAt ? borderButton : primaryButton}
      onClick={() => void mark(row, row.checkoutAt ? "undo-checkout" : "checkout")}>
      {saving === row.id ? "Guardando…" : row.checkoutAt ? "Desmarcar salida"
        : row.departure || row.occupancy === "checkout-pending" ? "Confirmar salida" : "Liberar para limpieza"}
    </button>;
  }

  function changeDate(value: string, showCleanings = false) {
    setCopy(null);
    const next = new URLSearchParams(params.toString());
    if (value) next.set("turnoverDate", value);
    else next.delete("turnoverDate");
    if (showCleanings) next.delete("turnoverTab");
    router.replace("/dashboard?" + next.toString(), { scroll: false });
  }

  function manualSaved(savedDate: string, message: string) {
    setManualEditor(undefined);
    setManualFeedback({ date: savedDate, message });
    if (savedDate !== current?.date) changeDate(savedDate, true);
    else {
      if (view !== "cleaning") selectView("cleaning");
      void refresh();
    }
  }
  async function movePriority(target: CleaningPriorityTarget, change: -1 | 1) {
    if (!administrator || !current || priorityRequest.current) return;
    const neighbor = order[target.position - 1 + change];
    if (!neighbor) return;
    priorityRequest.current = true;
    setPriorityBusy(true);
    setPriorityFeedback(undefined);
    try {
      const { position } = await updateCleaningPriority(current.date, target.key, neighbor, change);
      await refresh();
      setPriorityFeedback({ date: current.date, message: `${target.name} quedó en prioridad ${position}.` });
    } catch (error) {
      await refresh();
      setPriorityFeedback({ date: current.date, error: true, message: error instanceof Error ? error.message : "No se pudo guardar la prioridad." });
    } finally {
      priorityRequest.current = false;
      setPriorityBusy(false);
    }
  }
  function moveDay(days: number) {
    if (!selectedDate) return;
    const target = moveDate(selectedDate, days);
    if (target) changeDate(target);
  }
  function selectView(nextView: View) {
    const next = new URLSearchParams(params.toString());
    if (nextView === "cleaning") next.delete("turnoverTab");
    else next.set("turnoverTab", nextView);
    router.replace("/dashboard?" + next.toString(), { scroll: false });
  }

  async function copyCleanings() {
    if (!current || !cleaningCount) return;
    try {
      await navigator.clipboard.writeText(formatTurnoverCopy(current.date, cleanings, manualCleanings, order));
      setCopy({ date: current.date, error: false });
    } catch {
      setCopy({ date: current.date, error: true });
    }
  }

  if (denied && administrator && fallback) return fallback;
  const copyFeedback = copy && selectedDate === copy.date ? copy : null;

  return <section id="renthome-turnovers" className="mx-auto mb-6 max-w-3xl space-y-5 rounded-xl border border-[var(--line-2)] bg-[var(--bg-2)] p-4 sm:p-6">
    <header>
      <h1 className="text-2xl font-bold tracking-tight">{administrator ? "Check-ins / Check-outs" : "Supervisión de limpieza"}</h1>
      {current && <p className="mt-1 text-sm tabular-nums text-[var(--ink-2)]">
        {cleaningCount} {cleaningCount === 1 ? "limpieza" : "limpiezas"} · {arrivals.length} {arrivals.length === 1 ? "ingreso" : "ingresos"}
      </p>}
    </header>
    <RentHomePushControl required={!administrator} />
    {administrator && current?.supervisorSubscribed === false && (
      <p role="alert" className="rounded-lg border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-[var(--ink)]">
        <strong>Supervisión sin avisos.</strong> La supervisora debe permitir las notificaciones en su dispositivo.
      </p>
    )}
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={borderButton} aria-label="Día anterior" disabled={!selectedDate} onClick={() => moveDay(-1)}><ChevronLeft size={18} /></button>
        <input aria-label="Fecha de la agenda" type="date" value={selectedDate} onChange={(event) => changeDate(event.target.value)}
          className="min-h-11 min-w-0 max-w-36 flex-1 rounded-lg border border-[var(--line-2)] bg-[var(--bg)] px-2" />
        <button type="button" className={borderButton} aria-label="Día siguiente" disabled={!selectedDate} onClick={() => moveDay(1)}><ChevronRight size={18} /></button>
        <button type="button" className={borderButton} onClick={() => changeDate("")}>Hoy</button>
      </div>
      {current && <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="text-sm font-medium text-[var(--ink-2)] first-letter:uppercase">{calendar.format(new Date(current.date + "T00:00:00Z"))}</p>
        {administrator && <div className="grid w-full grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] gap-1.5 sm:flex sm:w-auto">
          <button type="button" disabled={!cleaningCount} onClick={() => void copyCleanings()} className={primaryButton + " gap-1.5 px-2 leading-tight sm:px-3"}>
            <Copy size={15} className="shrink-0" aria-hidden="true" />{copyFeedback && !copyFeedback.error ? "Limpiezas copiadas"
              : datedHeading("Copiar limpiezas", current.date, current.today, " de ")}
          </button>
          <button type="button" aria-haspopup="dialog" disabled={!current.properties?.length}
            onClick={() => { setManualFeedback(undefined); setManualEditor({ id: crypto.randomUUID() }); }}
            className={button + " gap-1.5 bg-[var(--ink)] px-2 leading-tight text-[var(--bg)] hover:opacity-80 sm:px-3"}>
            <CalendarPlus size={15} className="shrink-0" aria-hidden="true" /> Programar limpieza
          </button>
        </div>}
      </div>}
      {copyFeedback && <p role={copyFeedback.error ? "alert" : "status"} className="text-sm text-[var(--ink-2)]">
        {copyFeedback.error ? "No se pudo acceder al portapapeles. Permite el acceso y vuelve a intentarlo." : "Lista de la fecha seleccionada copiada."}
      </p>}
    </div>
    {denied && <p role="alert">La agenda de RentHome requiere que se configure el propietario de la operación.</p>}
    {error && <div role="alert" className="text-sm"><p>{error}</p><button type="button" className={borderButton} onClick={() => void refresh()}>Reintentar</button></div>}
    {status && saving === null && <p role="status" className="text-sm text-[var(--ink-2)]">{status}</p>}
    {manualFeedback?.date === current?.date && manualFeedback && <p role="status" className="text-sm text-[var(--ink-2)]">{manualFeedback.message}</p>}
    {priorityFeedback?.date === current?.date && priorityFeedback && <p role={priorityFeedback.error ? "alert" : "status"} className="text-sm text-[var(--ink-2)]">{priorityFeedback.message}</p>}
    {!current && !denied && !error && <p role="status">Cargando agenda…</p>}
    {current && <>
      {manualEditor && <ManualCleaningDialog key={manualEditor.id} editor={manualEditor} date={current.date}
        today={current.today} properties={current.properties ?? []} onClose={() => setManualEditor(undefined)} onSaved={manualSaved} />}
      <nav aria-label="Vistas de la agenda" className={"grid gap-1.5 " + (administrator ? "grid-cols-4" : "grid-cols-3")}>
        {tabs.filter(({ id }) => administrator || id !== "departures").map(({ id, label, icon: Icon, count, selected }) => <button type="button" key={id}
          aria-pressed={view === id} aria-controls="turnover-current-panel" onClick={() => selectView(id)}
          className={"grid min-h-14 place-content-center justify-items-center gap-0.5 rounded-lg border px-0.5 text-xs font-semibold tabular-nums sm:text-sm "
            + (view === id ? selected : "border-[var(--line-2)] hover:bg-[var(--bg-3)]")}>
          <span className="inline-flex items-center gap-1"><Icon size={15} aria-hidden="true" />{count}</span>
          {label}
        </button>)}
      </nav>
      {(view === "cleaning" || view === "ready") && <section id="turnover-current-panel" aria-labelledby="turnover-cleaning-heading">
          <h2 id="turnover-cleaning-heading" className="mb-2 text-lg font-semibold">
            {view === "ready" ? "Departamentos limpios y listos" : datedHeading("Limpiezas", current.date, current.today)}
          </h2>
          {administrator && view === "cleaning" && order.length > 1 && <p className="mb-3 text-sm text-[var(--ink-2)]">Usa las flechas para cambiar el orden de limpieza.</p>}
          {agenda.length === 0 && <p className="border-t border-[var(--line-2)] pt-4 text-sm text-[var(--ink-2)]">
            {view === "ready" ? "Todavía no hay limpiezas realizadas para esta fecha." : "No hay limpiezas pendientes para esta fecha."}
          </p>}
          <ul className="divide-y divide-[var(--line-2)] border-t border-[var(--line-2)]">
            {agenda.map((entry) => {
              const key = cleaningAgendaKey(entry);
              const position = view === "cleaning" ? priorityByKey.get(key) : undefined;
              const priorityTarget = position === undefined ? undefined : { key, position, total: order.length,
                name: "manual" in entry ? `${entry.manual.property.name} (durante la estadía)` : entry.turnover.name };
              if ("manual" in entry) return <RentHomeManualCleaningRow key={entry.manual.id + view}
                item={entry.manual} date={current.date} today={current.today} people={current.people ?? []}
                administrator={administrator} ready={view === "ready"} refresh={refresh}
                priorityTarget={priorityTarget} priorityBusy={priorityBusy} onPriority={(target, change) => void movePriority(target, change)}
                onReschedule={(item) => { setManualFeedback(undefined); setManualEditor({ id: item.id, item }); }} />;
              const row = entry.turnover;
              const rowKey = current.date + "-" + row.id;
              const detailsOpen = readyDetails === rowKey;
              const arrival = arrivalOnDate(row, current.date);
              return <li key={rowKey} className="flex flex-wrap items-center justify-between gap-3 py-4">
              <div className="min-w-0 space-y-1">
                <p className="font-semibold">{row.name}</p>
                <div className="flex flex-wrap items-center gap-1.5">
                  {view === "cleaning" && <span className={"inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold "
                    + (canClean(row) ? "border-emerald-500/55 bg-emerald-500/15" : "border-[var(--line-2)] bg-[var(--bg-3)]")}>
                    {canClean(row) ? <CircleCheck size={14} aria-hidden="true" /> : <Clock3 size={14} aria-hidden="true" />}
                    {!row.scheduled ? "Revisar reserva" : canClean(row) ? "Ya se puede limpiar" : row.occupancy === "checkout-pending" ? "En espera de salida" : "Por liberar"}
                  </span>}
                  {priorityTarget && <CleaningPriority position={priorityTarget.position} total={priorityTarget.total} />}
                </div>
                {administrator && row.departure ? <GuestMovement label="Sale" guest={row.departure} propertyId={row.id}
                  detail={departureLabel(row)} /> : <p className="text-sm tabular-nums text-[var(--ink-2)]">
                  {row.readyAt ? "Listo a las " + clock.format(new Date(row.readyAt))
                    : row.checkoutAt ? "Salió a las " + clock.format(new Date(row.checkoutAt))
                    : row.occupancy === "checkout-pending" ? "Salida por confirmar"
                    : "Limpieza pendiente de autorización"}
                  {!row.scheduled && !row.readyAt ? " · Revisar cambio de reserva" : ""}
                </p>}
                {arrival && (administrator ? <GuestMovement label="Ingreso el mismo día" guest={arrival} propertyId={row.id}
                  detail={`${arrival.nights} ${arrival.nights === 1 ? "noche" : "noches"}`} />
                  : <p className="text-sm text-[var(--ink-2)]">Ingreso el mismo día · {turnoverChannelName(arrival.channel)}</p>)}
                {administrator && row.cleaner && <p className="text-sm text-[var(--ink-2)]">
                  <strong>{row.readyAt ? "Realizada por" : "Asignada a"}</strong> {row.cleaner.name}
                </p>}
              </div>
              {administrator && priorityTarget ? <div className="flex flex-wrap items-center gap-2">
                <CleaningPriorityControls target={priorityTarget} busy={priorityBusy || saving !== null}
                  onMove={(target, change) => void movePriority(target, change)} />
                {checkoutButton(row)}
              </div> : checkoutButton(row)}
              {administrator && row.readyAt && <>
                <button type="button" className={button + " gap-2 border border-emerald-500/55 bg-emerald-500/12 hover:bg-emerald-500/20"}
                  aria-label={"Ver confirmación de limpieza de " + row.name} aria-expanded={detailsOpen} aria-controls={"ready-details-" + rowKey}
                  onClick={() => setReadyDetails(detailsOpen ? null : rowKey)}>
                  <CircleCheck size={23} strokeWidth={2.5} className="text-emerald-700 dark:text-emerald-300" aria-hidden="true" /> Listo
                </button>
                <p id={"ready-details-" + rowKey} hidden={!detailsOpen} className="w-full rounded-lg border border-emerald-500/35 bg-emerald-500/8 px-3 py-2 text-sm">
                  La supervisora confirmó que la limpieza terminó a las {clock.format(new Date(row.readyAt))}. El departamento está listo para recibir al huésped.
                </p>
              </>}
              {!administrator && canClean(row) && current.date <= current.today &&
                <button type="button" disabled={saving !== null} className={button + " bg-[var(--ink)] text-[var(--bg)] hover:opacity-80"}
                  onClick={() => void mark(row, "ready")}>{saving === row.id ? "Guardando…" : "Marcar listo"}</button>}
              {!administrator && row.readyAt && current.date <= current.today &&
                <button type="button" disabled={saving !== null} className={borderButton}
                  onClick={() => void mark(row, "reopen")}>{saving === row.id ? "Guardando…" : "Volver a pendiente"}</button>}
              {!administrator && (row.scheduled || row.readyAt) && <CleaningPersonPicker room={row} people={current.people ?? []} date={current.date} refresh={refresh} />}
            </li>;
            })}
          </ul>
        </section>}
      {view === "arrivals" && <section id="turnover-current-panel" aria-labelledby="turnover-arrivals">
        <h2 id="turnover-arrivals" className="mb-2 text-lg font-semibold">{datedHeading("Ingresos", current.date, current.today)}</h2>
        {arrivals.length === 0 ? <p className="border-t border-[var(--line-2)] pt-3 text-sm text-[var(--ink-2)]">No hay ingresos para esta fecha.</p>
          : <ul className="divide-y divide-[var(--line-2)] border-t border-[var(--line-2)]">
            {arrivals.map((row) => {
              const arrival = row.nextArrival;
              if (!arrival) return null;
              const status = row.readyAt ? "Departamento listo"
                : row.occupancy === "staying" ? "Estadía en curso según calendario"
                : row.occupancy === "owner-use" ? "Uso del propietario"
                : row.occupancy === "checkout-pending" ? "Salida por confirmar"
                : row.scheduled ? "Limpieza pendiente" : null;
              return <li key={row.id} className="space-y-1 py-3">
                <h3 className="break-words font-semibold">
                  {row.name}
                  {administrator && arrival.guestName && <> <span className="text-[var(--ink-2)]">· Ingresa</span>{" "}
                    <GuestName guest={arrival} propertyId={row.id} /></>}
                </h3>
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm tabular-nums text-[var(--ink-2)]">
                  <span>{arrival.nights} {arrival.nights === 1 ? "noche" : "noches"}</span>
                  <GuestChannel channel={arrival.channel} />
                  {administrator && !arrival.guestName && <span>Huésped sin registrar</span>}
                </div>
                {status && <p className="text-sm text-[var(--ink-2)]">{status}</p>}
              </li>;
            })}
          </ul>}
      </section>}
      {view === "departures" && <section id="turnover-current-panel" aria-labelledby="turnover-departures">
        <h2 id="turnover-departures" className="mb-2 text-lg font-semibold">{datedHeading("Salidas", current.date, current.today)}</h2>
        {departures.length === 0 ? <p className="border-t border-[var(--line-2)] pt-3 text-sm text-[var(--ink-2)]">No hay salidas previstas para esta fecha.</p>
          : <ul className="divide-y divide-[var(--line-2)] border-t border-[var(--line-2)]">
            {departures.map((row) => <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 space-y-1">
                <p className="font-semibold">{row.name}</p>
                {row.departure && <GuestMovement label="Sale" guest={row.departure} propertyId={row.id} detail={departureLabel(row)} />}
                <p className="text-sm text-[var(--ink-2)]">{row.readyAt ? "Departamento limpio y listo"
                  : row.scheduled ? "Requiere limpieza" : "Sin limpieza programada"}</p>
              </div>
              {checkoutButton(row)}
            </li>)}
          </ul>}
      </section>}
    </>}
  </section>;
}
