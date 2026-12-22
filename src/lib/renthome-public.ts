export const rentHomePublicOrigin = "https://renthome.deptosbo.com";
export const rentHomeWhatsApp = "https://wa.me/59174534737";
export const rentHomeLaunchPercent = 10;

const bolivianos = new Intl.NumberFormat("es-BO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function rentHomeMoney(minor: number) {
  return `Bs ${bolivianos.format(minor / 100)}`;
}

export function rentHomeLaunchQuote<T extends { totalMinor: number; floorBobMinor: number | null }>(quote: T) {
  const launchSavingsMinor = quote.floorBobMinor === null ? 0 : Math.min(
    Math.round(quote.totalMinor * rentHomeLaunchPercent / 100),
    Math.max(0, quote.totalMinor - quote.floorBobMinor),
  );
  return { ...quote, totalMinor: quote.totalMinor - launchSavingsMinor, launchSavingsMinor };
}
