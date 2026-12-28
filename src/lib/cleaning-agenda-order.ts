type TurnoverRow = { id: number; name: string; scheduled: boolean; priority?: number; checkoutAt: unknown; readyAt: unknown };
type ManualRow = { id: string; property: { name: string }; priority?: number; completedAt: unknown };

export const turnoverOrderKey = (id: number) => `turnover:${id}`;
export const manualOrderKey = (id: string) => `manual:${id}`;

export function readCleaningAgendaOrder(json?: string): string[] {
  if (!json) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === "string") : [];
  } catch {
    return [];
  }
}

export function pendingCleaningOrder(turnovers: TurnoverRow[], manuals: ManualRow[], saved: string[] = []) {
  const candidates = [
    ...turnovers.filter((row) => row.scheduled && !row.readyAt).map((row) => ({
      key: turnoverOrderKey(row.id), name: row.name, priority: row.priority ?? 0, available: Boolean(row.checkoutAt),
    })),
    ...manuals.filter((row) => !row.completedAt).map((row) => ({
      key: manualOrderKey(row.id), name: row.property.name, priority: row.priority ?? 0, available: true,
    })),
  ].sort((a, b) => b.priority - a.priority || Number(b.available) - Number(a.available) || a.name.localeCompare(b.name, "es") || a.key.localeCompare(b.key));
  const current = new Set(candidates.map(({ key }) => key));
  const ordered = saved.filter((key) => current.delete(key));
  return [...ordered, ...current];
}

export function moveCleaningPriority(order: string[], visible: ReadonlySet<string>, key: string, neighbor: string, direction: -1 | 1) {
  const visibleOrder = order.filter((item) => visible.has(item));
  const index = visibleOrder.indexOf(key);
  if (index < 0 || visibleOrder[index + direction] !== neighbor) return null;
  const next = [...order];
  const from = next.indexOf(key);
  const to = next.indexOf(neighbor);
  [next[from], next[to]] = [next[to], next[from]];
  return { order: next, position: index + direction + 1 };
}
