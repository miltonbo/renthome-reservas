export const initialCleaningPeople = ["Maria del Carmen", "Ana Perez", "Mariana Marin"];

export function normalizeCleaningPersonName(value: string) {
  return value.trim().replace(/\s+/gu, " ").normalize("NFC");
}

export function cleaningPersonKey(name: string) {
  return normalizeCleaningPersonName(name).normalize("NFKD").replace(/\p{M}/gu, "")
    .replace(/[’ʼ]/gu, "'").replace(/[‐‑]/gu, "-").toLocaleLowerCase("es");
}

export function parseCleaningPersonName(value: unknown) {
  if (typeof value !== "string") return null;
  const name = normalizeCleaningPersonName(value);
  const words = name.split(" ");
  if (name.length > 120 || words.length < 2 ||
    words.some((word) => !/^\p{L}+(?:['’ʼ‐‑-]\p{L}+)*$/u.test(word))) return null;
  const displayName = words.map((word) => word.toLocaleLowerCase("es")
    .replace(/^\p{L}/u, (initial) => initial.toLocaleUpperCase("es"))).join(" ");
  return { name: displayName, normalizedName: cleaningPersonKey(name) };
}
