"use client";

import { useId, useState, type FormEvent } from "react";
import type { CleaningPerson } from "@/components/renthome-turnover-data";
import { parseCleaningPersonName } from "@/lib/cleaning-person-name";

const control = "min-h-11 min-w-0 rounded-lg border border-[var(--line-2)] bg-[var(--bg)] px-2.5 text-sm";
const secondary = control + " font-semibold hover:bg-[var(--bg-3)] disabled:opacity-60";
const primary = "min-h-11 rounded-lg bg-[var(--brand-navy)] px-3 font-semibold text-white hover:opacity-90 disabled:opacity-60";

export function CleaningPersonPicker({ room, date, people, refresh, manualId }: {
  room: { id: number; cleaner: CleaningPerson | null; readyAt: string | null };
  date: string;
  people: CleaningPerson[];
  refresh: () => Promise<void>;
  manualId?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<CleaningPerson>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || busy) return;
    const person = selected === "new" ? parseCleaningPersonName(name) : null;
    if (selected === "new" && !person) return setError("Escribe un nombre de al menos dos palabras, usando letras.");
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/renthome-turnovers", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ propertyId: room.id, date, manualId, ...(person ? { name: person.name } : { cleanerId: Number(selected) }) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "No se pudo asignar la limpieza.");
      setSaved(data.cleaner);
      await refresh();
      setOpen(false);
    } catch (error) {
      setError(error instanceof Error ? error.message : "No se pudo asignar la limpieza. Intenta de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  const cleaner = room.cleaner ?? saved;
  return <div className="w-full text-sm">
    {!open ? <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {cleaner && <span className="text-[var(--ink-2)]"><strong>{room.readyAt ? "Realizada por" : "Asignada a"}</strong> {cleaner.name}</span>}
      <button type="button" className={cleaner ? secondary : primary} onClick={() => {
        setSelected(cleaner ? String(cleaner.id) : "");
        setName("");
        setError("");
        setOpen(true);
      }}>{cleaner ? "Cambiar responsable" : "Asignar"}</button>
    </div> : <form onSubmit={submit} className="space-y-2 border-t border-[var(--line-2)] pt-3">
      <label className="grid gap-1 font-medium" htmlFor={id}>Responsable de la limpieza
        <select id={id} className={control} value={selected} disabled={busy}
          onChange={(event) => { setSelected(event.target.value); setError(""); }} required>
          <option value="">Selecciona una persona</option>
          {people.map((person) => <option key={person.id} value={String(person.id)}>{person.name}</option>)}
          <option value="new">Registrar otra persona</option>
        </select>
      </label>
      {selected === "new" && <label className="grid gap-1 font-medium">Nombre completo
        <input className={control} value={name} disabled={busy} onChange={(event) => { setName(event.target.value); setError(""); }}
          maxLength={120} placeholder="Nombre y apellido" autoComplete="off" required />
        <span className="text-xs font-normal text-[var(--ink-2)]">Usa al menos dos palabras. Si el nombre ya existe, se usará la misma ficha.</span>
      </label>}
      {error && <p role="alert" className="text-sm font-medium text-[var(--ink)]">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy || !selected}
          className={primary}>
          {busy ? "Guardando…" : "Guardar asignación"}
        </button>
        <button type="button" disabled={busy} className={secondary} onClick={() => setOpen(false)}>Cancelar</button>
      </div>
    </form>}
    {saved && !open && <span role="status" className="sr-only">Asignación guardada para {saved.name}.</span>}
  </div>;
}
