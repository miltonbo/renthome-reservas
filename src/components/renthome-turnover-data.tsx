"use client";

import { useCallback, useEffect, useState } from "react";
import type { CheckoutStay } from "@/lib/renthome-turnover-checkout";

export type CleaningPerson = { id: number; name: string };
export type ManualCleaning = {
  id: string;
  propertyId: number;
  property: { name: string };
  date: string;
  time: string;
  updatedAt: string;
  completedAt: string | null;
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
  cleaner: CleaningPerson | null;
};
export type TurnoverAction = "checkout" | "undo-checkout" | "ready" | "reopen";
type Board = { today: string; checkoutThrough: string; date: string; rows: Turnover[]; people?: CleaningPerson[]; supervisorSubscribed?: boolean;
  manualCleanings?: ManualCleaning[]; properties?: CleaningPerson[] };
const endpoint = "/api/renthome-turnovers";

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
export function arrivalLabel(arrival: NonNullable<Turnover["nextArrival"]>, day: string, includeChannel = true) {
  const dateLabel = arrival.date.slice(8, 10) + "/" + arrival.date.slice(5, 7);
  const when = arrival.arrivalAsap ? (arrival.date === day ? "" : dateLabel + " · ") + "Lo más antes posible"
    : arrival.date === day ? arrival.time : dateLabel + " a las " + arrival.time;
  return when + (includeChannel ? " · " + turnoverChannelName(arrival.channel) : "") + " · "
    + arrival.nights + (arrival.nights === 1 ? " noche" : " noches");
}

export function arrivalOnDate(room: Turnover, date: string) {
  return room.nextArrival?.date === date ? room.nextArrival : null;
}

const noSameDayArrival = "Sin ingreso ese día";

export function formatTurnoverCopy(date: string, rows: Turnover[], manualCleanings: ManualCleaning[] = []) {
  const manualLines = manualCleanings.map((item, index) =>
    (index + 1) + ". *" + item.property.name + "* · " + item.time
      + (item.completedAt ? " · Realizada" : " · Durante la estadía")
      + (item.cleaner ? " · " + item.cleaner.name : ""));
  return [
    "*LIMPIEZAS " + date.slice(8, 10) + "/" + date.slice(5, 7) + "*",
    ...rows.filter((room) => room.scheduled || room.readyAt || (room.checkoutAt && !room.departure)).map((room, index) => {
      const status = room.readyAt ? "Limpio y listo"
        : !room.scheduled ? "Revisar cambio de reserva"
        : room.checkoutAt ? "Salida confirmada"
        : room.occupancy === "checkout-pending" ? "Salida prevista " + room.checkOutTime
        : "Limpieza programada";
      const arrival = arrivalOnDate(room, date);
      const next = arrival ? "Ingreso " + arrivalLabel(arrival, date) : noSameDayArrival;
      const cleaner = room.cleaner ? (room.readyAt ? " · Realizada por " : " · Asignada a ") + room.cleaner.name : "";
      return (index + 1) + ". *" + room.name + "*: " + status + " · " + next + cleaner;
    }),
    ...(manualLines.length ? ["*LIMPIEZAS MANUALES*", ...manualLines] : []),
  ].join("\n\n");
}

const colors = {
  red: "border-rose-500/55 bg-rose-500/12",
  yellow: "border-amber-500/55 bg-amber-400/14",
  green: "border-emerald-500/55 bg-emerald-500/12",
};
export function CleaningPriority({ room, date }: { room: Turnover; date: string }) {
  const arrival = arrivalOnDate(room, date);
  const early = arrival?.arrivalAsap;
  const color = !arrival ? "green" : early || arrival.channel === "airbnb" ? "red" : "yellow";
  return <span className={"inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold text-[var(--ink)] " + colors[color]}>
    {early ? "Prioridad por ingreso temprano" : color === "red" ? "Prioridad Airbnb"
      : color === "yellow" ? "Prioridad por ingreso" : noSameDayArrival}
  </span>;
}

export function canClean(row: Turnover) {
  return Boolean(row.scheduled && row.checkoutAt && !row.readyAt);
}

export function compareNextArrivals(a: Turnover["nextArrival"], b: Turnover["nextArrival"]) {
  return (a?.date ?? "9999").localeCompare(b?.date ?? "9999")
    || Number(Boolean(b?.arrivalAsap)) - Number(Boolean(a?.arrivalAsap))
    || (a?.arrivalAsap && b?.arrivalAsap ? 0 : (a?.time ?? "").localeCompare(b?.time ?? ""));
}

export function sortCleanings(a: Turnover, b: Turnover, date: string) {
  const aArrival = arrivalOnDate(a, date);
  const bArrival = arrivalOnDate(b, date);
  return Number(canClean(b)) - Number(canClean(a))
    || compareNextArrivals(aArrival, bArrival)
    || Number(bArrival?.channel === "airbnb") - Number(aArrival?.channel === "airbnb")
    || (aArrival ? b.checkOutTime.localeCompare(a.checkOutTime) : a.checkOutTime.localeCompare(b.checkOutTime))
    || a.name.localeCompare(b.name, "es");
}

export function cleaningWindow(row: Turnover, date: string) {
  const arrival = arrivalOnDate(row, date);
  if (!arrival || arrival.arrivalAsap) return null;
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  const window = minutes(arrival.time) - minutes(row.checkOutTime);
  if (!Number.isFinite(window)) return null;
  if (window <= 0) return "Sin margen entre la salida y el ingreso previstos";
  const hours = Math.floor(window / 60);
  const rest = window % 60;
  return "Ventana prevista: " + [hours ? hours + " h" : "", rest ? rest + " min" : ""].filter(Boolean).join(" ");
}
