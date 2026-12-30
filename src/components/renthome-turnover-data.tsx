"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { CheckoutStay } from "@/lib/renthome-turnover-checkout";
import { manualOrderKey, pendingCleaningOrder, turnoverOrderKey } from "@/lib/cleaning-agenda-order";

export type CleaningPerson = { id: number; name: string };
export type ManualCleaning = {
  id: string;
  propertyId: number;
  property: { name: string };
  date: string;
  time: string;
  updatedAt: string;
  completedAt: string | null;
  priority?: number;
  cleaner: CleaningPerson | null;
};
export type TurnoverGuest = { channel: string; guestName?: string | null; reservationId?: number | null };
export type Turnover = {
  id: number;
  name: string;
  scheduled: boolean;
  checkOutTime: string;
  departure?: TurnoverGuest | null;
  nextArrival: (TurnoverGuest & { date: string; time: string; nights: number; arrivalAsap?: boolean }) | null;
  occupancy: "checkout-pending" | "staying" | "arrival-pending" | "no-stay" | "owner-use";
  checkoutAt: string | null;
  readyAt: string | null;
  priority?: number;
  cleaner: CleaningPerson | null;
};
export type TurnoverAction = "checkout" | "undo-checkout" | "ready" | "reopen";
type Board = { today: string; checkoutThrough: string; date: string; rows: Turnover[]; people?: CleaningPerson[]; supervisorSubscribed?: boolean;
  manualCleanings?: ManualCleaning[]; properties?: CleaningPerson[]; priorityOrder?: string[] };
const endpoint = "/api/renthome-turnovers";

export type CleaningPriorityTarget = { key: string; position: number; total: number; name: string };

export async function updateCleaningPriority(date: string, key: string, neighbor: string, direction: -1 | 1): Promise<{ position: number }> {
  const response = await fetch(endpoint, {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "priority", date, key, neighbor, direction }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error ?? "No se pudo guardar la prioridad.");
  }
  return response.json();
}

export function CleaningPriorityControls({ target, busy, onMove }: {
  target: CleaningPriorityTarget; busy: boolean; onMove: (item: CleaningPriorityTarget, change: -1 | 1) => void;
}) {
  const style = "inline-flex size-11 items-center justify-center rounded-lg border border-[var(--line-2)] hover:bg-[var(--bg-3)] focus-visible:outline-2 disabled:opacity-40";
  return <div className="flex gap-1" role="group" aria-label={`Prioridad de ${target.name}`}>
    <button type="button" className={style} aria-label={`Subir prioridad de ${target.name}`} title="Subir prioridad"
      disabled={busy || target.position <= 1} onClick={() => onMove(target, -1)}><ArrowUp size={17} aria-hidden="true" /></button>
    <button type="button" className={style} aria-label={`Bajar prioridad de ${target.name}`} title="Bajar prioridad"
      disabled={busy || target.position >= target.total} onClick={() => onMove(target, 1)}><ArrowDown size={17} aria-hidden="true" /></button>
  </div>;
}

export async function updateRentHomeTurnover(propertyId: number, date: string, action: TurnoverAction, stay?: CheckoutStay) {
  const response = await fetch(endpoint, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ propertyId, date, action, stay }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error ?? "No se pudo guardar el cambio.");
  }
}

export function useRentHomeTurnovers(date: string, enabled = true) {
  const [board, setBoard] = useState<Board | null>(null);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState<number | null>(null);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!enabled) return;
    try {
      const response = await fetch(endpoint + (date ? "?date=" + encodeURIComponent(date) : ""), { cache: "no-store", signal });
      if (response.status === 403) return setDenied(true);
      if (!response.ok) throw new Error("No se pudo actualizar la agenda.");
      const data: Board = await response.json();
      if (!signal?.aborted) {
        setDenied(false);
        setBoard(data);
        setError("");
      }
    } catch {
      if (!signal?.aborted) setError("No se pudo actualizar la agenda. Intenta de nuevo.");
    }
  }, [date, enabled]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const update = () => {
      if (document.visibilityState === "visible") void refresh(controller.signal);
    };
    update();
    const timer = window.setInterval(update, 20_000);
    document.addEventListener("visibilitychange", update);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [refresh, enabled]);

  const current = board && board.date === (date || board.today) ? board : null;
  async function mark(row: Turnover, action: TurnoverAction) {
    if (!current || saving !== null) return;
    setSaving(row.id);
    setError("");
    setStatus("");
    try {
      await updateRentHomeTurnover(row.id, current.date, action);
      await refresh();
      setStatus(action === "ready" ? row.name + " está listo para recibir."
        : action === "reopen" ? row.name + " vuelve a estar pendiente de limpieza."
        : action === "undo-checkout" ? "Se desmarcó la salida de " + row.name + "."
        : "Salida confirmada en " + row.name + ".");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar el cambio.");
    } finally {
      setSaving(null);
    }
  }
  return { current, denied, error, status, saving, refresh, mark };
}

const channels: Record<string, string> = { airbnb: "Airbnb", booking: "Booking.com", direct: "Directo", vrbo: "Vrbo", expedia: "Expedia" };
export function turnoverChannelName(channel: string) {
  return channels[channel] || channel || "Canal sin identificar";
}
export function arrivalOnDate(room: Turnover, date: string) {
  return room.nextArrival?.date === date ? room.nextArrival : null;
}

const noSameDayArrival = "Sin ingreso ese día";

export function formatTurnoverCopy(date: string, rows: Turnover[], manualCleanings: ManualCleaning[] = [], savedOrder?: string[]) {
  const cleanings = rows.filter((room) => room.scheduled || room.readyAt || (room.checkoutAt && !room.departure));
  const order = pendingCleaningOrder(cleanings, manualCleanings, savedOrder);
  const priorities = new Map(order.map((key, index) => [key, index + 1]));
  const agenda = [...sortCleaningAgenda(cleanings.filter(({ readyAt }) => !readyAt), manualCleanings.filter(({ completedAt }) => !completedAt), order),
    ...sortCleaningAgenda(cleanings.filter(({ readyAt }) => readyAt), manualCleanings.filter(({ completedAt }) => completedAt))];
  return [
    "*LIMPIEZAS " + date.slice(8, 10) + "/" + date.slice(5, 7) + "*",
    ...agenda.map((item, index) => {
      if ("manual" in item) {
        const task = item.manual;
        const time = task.time ? " · Hora programada " + task.time : "";
        return `${index + 1}. *${task.property.name}*: ${task.completedAt ? "Realizada" : `Prioridad ${priorities.get(manualOrderKey(task.id))}`} · Durante la estadía${time}${task.cleaner ? " · " + task.cleaner.name : ""}`;
      }
      const room = item.turnover;
      const status = room.readyAt ? "Limpio y listo"
        : !room.scheduled ? "Revisar cambio de reserva"
        : room.checkoutAt ? "Salida confirmada"
        : room.occupancy === "checkout-pending" ? "Salida por confirmar"
        : "Limpieza programada";
      const arrival = arrivalOnDate(room, date);
      const next = arrival ? "Ingreso el mismo día · " + turnoverChannelName(arrival.channel) : noSameDayArrival;
      const cleaner = room.cleaner ? (room.readyAt ? " · Realizada por " : " · Asignada a ") + room.cleaner.name : "";
      const priority = priorities.get(turnoverOrderKey(room.id));
      return (index + 1) + ". *" + room.name + "*: " + status + " · " + next + cleaner + (priority ? " · Prioridad " + priority : "");
    }),
  ].join("\n\n");
}

export function CleaningPriority({ position, total }: { position: number; total: number }) {
  const warm = total > 1 ? Math.round(100 * (total - position) / (total - 1)) : 100;
  const color = `color-mix(in oklab, #e11d48 ${warm}%, #2563eb)`;
  return <span className="inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold text-[var(--ink)] tabular-nums"
    style={{ borderColor: color, backgroundColor: `color-mix(in oklab, ${color} 13%, transparent)` }}>
    Prioridad {position}
  </span>;
}

export function canClean(row: Turnover) {
  return Boolean(row.scheduled && row.checkoutAt && !row.readyAt);
}

export function sortCleanings(a: Turnover, b: Turnover) {
  return (b.readyAt ? 0 : b.priority ?? 0) - (a.readyAt ? 0 : a.priority ?? 0)
    || Number(canClean(b)) - Number(canClean(a))
    || a.name.localeCompare(b.name, "es");
}

export type CleaningAgendaItem = { manual: ManualCleaning } | { turnover: Turnover };

export const cleaningAgendaKey = (item: CleaningAgendaItem) => "manual" in item ? manualOrderKey(item.manual.id) : turnoverOrderKey(item.turnover.id);

export function sortCleaningAgenda(turnovers: Turnover[], manual: ManualCleaning[], savedOrder?: string[]): CleaningAgendaItem[] {
  const rank = new Map(pendingCleaningOrder(turnovers, manual, savedOrder).map((key, index) => [key, index]));
  const available = (item: CleaningAgendaItem) => "manual" in item || canClean(item.turnover);
  const name = (item: CleaningAgendaItem) => "manual" in item ? item.manual.property.name : item.turnover.name;
  const items: CleaningAgendaItem[] = [...manual.map((item) => ({ manual: item })), ...turnovers.map((item) => ({ turnover: item }))];
  return items.sort((a, b) => (rank.get(cleaningAgendaKey(a)) ?? rank.size) - (rank.get(cleaningAgendaKey(b)) ?? rank.size)
    || Number(available(b)) - Number(available(a)) || name(a).localeCompare(name(b), "es"));
}
