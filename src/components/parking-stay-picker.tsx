"use client";

import { useId, useRef } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { ChevronDown, Search, X } from "lucide-react";
import { reservationFieldControl, reservationFieldLabel } from "@/components/reservation-form-dialog";
import { formatParkingStayDate, matchesParkingStay, type ParkingStayOption } from "@/lib/parking-stay";

export function ParkingStayPicker({ options, selectedKey, disabled, onSelect }: {
  options: ParkingStayOption[];
  selectedKey: string;
  disabled: boolean;
  onSelect: (option: ParkingStayOption | null) => void;
}) {
  const inputId = useId();
  const popupContainer = useRef<HTMLDivElement>(null);
  const selected = options.find(({ key }) => key === selectedKey) ??
    (selectedKey ? { key: selectedKey, name: "Reserva vinculada no disponible", propertyName: "", checkIn: "", checkOut: "" } : null);

  return <div ref={popupContainer} className="sm:col-span-2">
    <Combobox.Root
      items={options}
      value={selected}
      onValueChange={onSelect}
      itemToStringLabel={(option) => option.name}
      isItemEqualToValue={(option, value) => option.key === value.key}
      filter={matchesParkingStay}
      disabled={disabled}
      autoHighlight
    >
      <label htmlFor={inputId} className={reservationFieldLabel}>Reserva de alojamiento vinculada (opcional)</label>
      <div className="relative">
        <Search aria-hidden size={16} className="pointer-events-none absolute left-3 top-3 text-[var(--ink-3)]" />
        <Combobox.Input id={inputId} autoFocus placeholder="Nombre del huésped, Airbnb o fecha" className={reservationFieldControl + " pl-9 pr-20"} />
        <div className="absolute inset-y-0 right-1 flex items-center">
          <Combobox.Clear type="button" aria-label="Quitar reserva vinculada" className="grid size-8 place-items-center rounded hover:bg-[var(--bg-3)]"><X size={15} aria-hidden /></Combobox.Clear>
          <Combobox.Trigger type="button" aria-label="Mostrar reservas" className="grid size-8 place-items-center rounded hover:bg-[var(--bg-3)]"><ChevronDown size={16} aria-hidden /></Combobox.Trigger>
        </div>
      </div>
      {selected?.checkIn && <p className="mt-1 text-xs text-[var(--ink-3)]">
        {selected.propertyName} · {formatParkingStayDate(selected.checkIn)} a {formatParkingStayDate(selected.checkOut)}
      </p>}
      <Combobox.Portal container={popupContainer}>
        <Combobox.Positioner positionMethod="fixed" sideOffset={5} className="z-[60] w-[var(--anchor-width)]">
          <Combobox.Popup className="overflow-hidden rounded-lg border border-[var(--line-2)] bg-[var(--bg-2)] text-[var(--ink)] shadow-lg">
            <Combobox.Empty className="p-3 text-xs text-[var(--ink-3)] empty:hidden">No se encontraron reservas en este edificio.</Combobox.Empty>
            <Combobox.List className="max-h-[min(16rem,var(--available-height))] divide-y divide-[var(--line)] overflow-y-auto overscroll-contain">
              {(option: ParkingStayOption) => <Combobox.Item key={option.key} value={option} className="grid cursor-pointer gap-0.5 px-3 py-2 text-sm data-[highlighted]:bg-[var(--bg-3)]">
                <span className="font-medium">{option.name}</span>
                <span className="text-xs text-[var(--ink-3)]">{option.propertyName} · {formatParkingStayDate(option.checkIn)} a {formatParkingStayDate(option.checkOut)}</span>
              </Combobox.Item>}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  </div>;
}
