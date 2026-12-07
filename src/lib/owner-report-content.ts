import { averageNight, occupancyPercent, ownerReservationAmounts, ownerUnitLabel, periodMonth, reportMoney, roundReportMoney, type OwnerReportDetails } from "@/lib/owner-report";

export type ReportTable = { headers: string[]; rows: string[][]; widths: number[]; numeric?: number[]; emphasizeLast?: boolean };
export type ReportChart = { kind: "chart"; occupancy: string; rate: string; parts: { label: string; value: number; color: string }[] };
export type ReportBlock =
  | { kind: "heading" | "note"; text: string }
  | { kind: "table"; table: ReportTable }
  | ReportChart
  | { kind: "page" };

const money = reportMoney;
const date = (key: string) => key.split("-").reverse().join("/");
const channelNames: Record<string, string> = { direct: "Directo", booking: "Booking.com", airbnb: "Airbnb", vrbo: "Vrbo" };
const pct = (value: number | null) => value === null ? "—" : value.toLocaleString("es-BO", { style: "percent", maximumFractionDigits: 1 });
const average = (value: number | null) => value === null ? "—" : money(value);
const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
const heading = (text: string): ReportBlock => ({ kind: "heading", text });
const note = (text: string): ReportBlock => ({ kind: "note", text });
const table = (value: ReportTable): ReportBlock => ({ kind: "table", table: value });

export function ownerReportContent(data: OwnerReportDetails) {
  const calculations = data.reservations.map((reservation) => ({
    ...reservation,
    amounts: ownerReservationAmounts(reservation.receivedBOB, reservation.receivedUSD, reservation.channel, data.exchangeRate, data.bookingFeeBps, data.feeBps),
  }));
  const usesDeclared = calculations.some(({ declared }) => declared);
  const totals = calculations.filter(({ included }) => included).reduce((sum, { amounts }) => ({
    received: sum.received + amounts.received,
    booking: sum.booking + amounts.booking,
    net: sum.net + amounts.net,
    administration: sum.administration + amounts.administration,
  }), { received: 0, booking: 0, net: 0, administration: 0 });
  const cleaning = roundReportMoney(data.cleanings.reduce((sum, row) => sum + row.amount, 0));
  const payable = roundReportMoney(totals.net - totals.administration - cleaning);
  const [occupied, free, blocked] = [data.occupancy.occupied, data.occupancy.free, data.occupancy.blocked];
  const historyTotal = data.history.reduce((sum, { stats }) => ({
    occupied: sum.occupied + stats.occupied,
    free: sum.free + stats.free,
    blocked: sum.blocked + stats.blocked,
    quoted: sum.quoted + stats.quoted,
    pricedNights: sum.pricedNights + stats.pricedNights,
  }), { occupied: 0, free: 0, blocked: 0, quoted: 0, pricedNights: 0 });
  const period = data.from.slice(0, 7) === data.to.slice(0, 7)
    ? capitalize(periodMonth(data.from))
    : `Del ${date(data.from)} al ${date(data.to)}`;
  const coverage = data.occupancyEnd <= data.occupancyStart ? "El período no tiene noches transcurridas con historial de calendario."
    : `Cobertura del calendario desde el ${date(data.occupancyStart)} hasta antes del ${date(data.occupancyEnd)}. La ocupación se calcula sobre las noches comercializables. El promedio pondera las noches con tarifa declarada o, en su defecto, registrada en la reserva.`;
  const chart: ReportChart = {
    kind: "chart",
    occupancy: pct(occupancyPercent(data.occupancy)),
    rate: average(averageNight(data.occupancy)),
    parts: [
      { label: "Noches ocupadas", value: occupied, color: "16746B" },
      { label: "Noches libres", value: free, color: "A9C9D9" },
      { label: "Noches bloqueadas", value: blocked, color: "C89146" },
    ],
  };
  const blocks: ReportBlock[] = [
    heading("Ocupación del período"),
    chart,
    note(coverage),
    table({ headers: ["Datos del alojamiento", "Información"], widths: [0.34, 0.66], rows: [
      ["Propietario", data.owner || "Pendiente de registrar"],
      ["Departamento", ownerUnitLabel(data.property, data.building)],
      ["Edificio", data.building || "Pendiente de registrar"],
      ["Período de conciliación", `${date(data.from)} al ${date(data.to)}`],
      ["Fecha de emisión", date(data.issued)],
    ] }),
    heading("Liquidación del período"),
    table({ headers: ["Concepto", "Importe"], widths: [0.73, 0.27], numeric: [1], emphasizeLast: true, rows: [
      [usesDeclared ? "Base de liquidación del informe" : "Cobros conciliables", money(totals.received)],
      ["Comisión del canal Booking.com", money(totals.booking)],
      ["Ingreso después de comisión del canal", money(totals.net)],
      [`Comisión de administración (${pct(data.feeBps / 10_000)})`, money(totals.administration)],
      [`Limpieza y lavandería (${data.cleanings.length} salidas)`, money(cleaning)],
      [payable >= 0 ? "Saldo a favor del propietario" : "Saldo a cubrir por el propietario", money(Math.abs(payable))],
    ] }),
    note(`El informe convierte los importes en dólares a ${money(data.exchangeRate)} por USD 1. En Booking.com la comisión de administración se aplica después de la deducción del canal.`),
    { kind: "page" },
    heading(usesDeclared ? "Reservas y base de liquidación" : "Reservas y cobros"),
    note(usesDeclared
      ? "Para las salidas del período, la base usa la tarifa declarada por noche cuando está registrada y los cobros conciliables en los demás casos. Las reservas pendientes se muestran como referencia."
      : "El detalle corresponde a los tramos cuya salida cae en el período. Los cobros pendientes de conciliar se muestran como referencia."),
    ...(calculations.length ? [table({
      headers: ["Ingreso", "Salida", "Canal", "Noches", usesDeclared ? "Hospedaje" : "Precio reserva", usesDeclared ? "Base en Bs" : "Cobrado en Bs", "Comisión adm."],
      widths: [0.14, 0.14, 0.11, 0.115, 0.16, 0.155, 0.18], numeric: [3, 4, 5, 6],
      rows: calculations.map((row) => [
        date(row.checkIn), date(row.checkOut), channelNames[row.channel] || row.channel, String(row.nights),
        row.declared || row.reservationPrice > 0 ? money(row.reservationPrice, row.currency) : "—",
        money(row.amounts.received), row.included ? money(row.amounts.administration) : "Pendiente",
      ]),
    })] : [note("No hay salidas de reservas registradas en el período.")]),
    heading("Limpiezas por salida y lavandería"),
    note(`El cargo de ${money(data.serviceFee)} cubre limpieza y lavandería al término de la estadía, incluidas sus extensiones.`),
    ...(data.cleanings.length ? [table({ headers: ["Fecha", "Concepto", "Importe"], widths: [0.20, 0.57, 0.23], numeric: [2], emphasizeLast: true, rows: [
      ...data.cleanings.map((item) => [date(item.date), "Limpieza después del check-out", money(item.amount)]),
      ["", "Total de limpieza y lavandería", money(cleaning)],
    ] })] : [note("No se contabilizaron limpiezas por salida final en el período.")]),
    ...(data.blockedPeriods.length ? [heading("Bloqueos manuales"), table({ headers: ["Desde", "Hasta (sin incluir)", "Noches"], widths: [0.33, 0.43, 0.24], numeric: [2], rows: data.blockedPeriods.map((item) => [date(item.checkIn), date(item.checkOut), String(item.nights)]) })] : []),
    heading("Historial del alojamiento"),
    ...(data.history.length ? [
      note("Meses anteriores con datos desde el inicio del historial, hasta un máximo de doce meses. Los promedios se ponderan por noches."),
      table({ headers: ["Mes", "Ocupadas", "Libres", "Bloqueadas", "Ocupación", "Tarifa por noche"], widths: [0.26, 0.13, 0.10, 0.15, 0.15, 0.21], numeric: [1, 2, 3, 4, 5], emphasizeLast: true, rows: [
        ...data.history.map(({ month, stats }) => [
          capitalize(periodMonth(month)), String(stats.occupied), String(stats.free), String(stats.blocked),
          pct(occupancyPercent(stats)), average(averageNight(stats)),
        ]),
        ["Histórico", String(historyTotal.occupied), String(historyTotal.free), String(historyTotal.blocked), pct(occupancyPercent(historyTotal)), average(averageNight(historyTotal))],
      ] }),
    ] : [note("El alojamiento aún no tiene meses anteriores con historial registrado.")]),
  ];
  return { title: "Informe de administración", period, blocks, chart };
}
