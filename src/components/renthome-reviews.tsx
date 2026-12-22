const source = "https://www.airbnb.com.bo/rooms/1155335161736465784";
const reviews = [
  { date: "Mayo de 2026", summary: "El departamento estaba impecable. Le gustaron el cowork, el gimnasio y la piscina de la azotea." },
  { date: "Agosto de 2026", summary: "Valoró el espacio para guardar sus cosas, la cocina, el baño y el sauna de vapor." },
  { date: "Junio de 2026", summary: "Destacó las comodidades de las instalaciones y la cercanía a los servicios de la zona." },
  { date: "Septiembre de 2025", summary: "Recomendó el departamento y destacó las vistas a la ciudad." },
];

export function RentHomeReviews({ servedGuests }: { servedGuests: number }) {
  return <section aria-labelledby="renthome-reviews" className="mt-10 space-y-4 border-t border-[var(--rh-line)] pt-7">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 id="renthome-reviews" className="text-2xl font-extrabold">Opiniones de huéspedes</h2>
      {servedGuests > 0 && <div>
        <p className="font-bold text-[var(--rh-brand)]">Al menos {servedGuests.toLocaleString("es-BO")} huéspedes atendidos</p>
        <p className="text-xs text-[var(--rh-muted)]">Según las estadías completadas registradas en RentHome.</p>
      </div>}
    </div>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {reviews.map(({ date, summary }) => <article key={date} className="rounded-xl border border-[var(--rh-line)] bg-white p-4">
        <h3 className="text-sm font-extrabold">5 de 5 · Sky Elite</h3>
        <p className="mt-2 text-sm leading-relaxed">{summary}</p>
        <p className="mt-2 text-xs text-[var(--rh-muted)]">{date} · Resumen de una reseña de Airbnb</p>
      </article>)}
    </div>
    <a href={source} className="inline-flex min-h-11 items-center text-sm font-bold text-[var(--rh-brand)] underline" target="_blank" rel="noreferrer">Ver reseñas originales en Airbnb</a>
  </section>;
}
