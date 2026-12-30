import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  context: vi.fn(), property: vi.fn(), find: vi.fn(), create: vi.fn(), update: vi.fn(), notify: vi.fn(),
}));
vi.mock("next/server", () => ({ after: (send: () => Promise<void>) => send() }));
vi.mock("@/lib/auth", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/renthome", () => ({ rentHomeOwner: () => 1 }));
vi.mock("@/lib/messaging-availability", () => ({ boliviaDateString: () => "2026-11-30" }));
vi.mock("@/lib/renthome-cleaning-access", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/renthome-cleaning-access")>(),
  getRentHomeCleaningContext: mocks.context,
}));
vi.mock("@/lib/renthome-push", () => ({ notifyRentHome: mocks.notify, pushConfig: () => true }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  property: { findFirst: mocks.property },
  rentHomeManualCleaning: { create: mocks.create, findFirst: mocks.find, updateMany: mocks.update },
} }));

const id = "c2592efd-c98e-46ee-9a31-1edd5472b874";
const current = { id, propertyId: 5, property: { name: "Depto QA" }, date: "2026-11-30", time: "12:30",
  updatedAt: new Date("2026-11-30T12:00:00Z"), cancelledAt: null, completedAt: null, cleanerId: 8 };
const submit = (action: string, body: object = {}) => POST(new Request("http://localhost/api/renthome-turnovers/manual", {
  method: "POST", body: JSON.stringify({ id, action, ...body }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ ownerId: 1, scope: 2, supervisor: false });
  mocks.property.mockResolvedValue(current.property);
  mocks.find.mockResolvedValue(current);
  mocks.update.mockResolvedValue({ count: 1 });
});

it("schedules in the operator's property scope and sends only one notice when retried", async () => {
  const slot = { propertyId: current.propertyId, date: current.date, time: current.time };
  mocks.create.mockResolvedValueOnce(current).mockRejectedValueOnce({ code: "P2002" });
  expect((await submit("schedule", slot)).status).toBe(201);
  expect((await submit("schedule", slot)).status).toBe(200);
  expect(mocks.create).toHaveBeenCalledWith({ data: { id, ...slot } });
  expect(mocks.find).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ time: current.time }) }));
  expect(mocks.property.mock.calls[0][0].where).toEqual({ id: 5, userId: 1, isPaused: false, managers: { some: { managerId: 2 } } });
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith("supervisors", expect.objectContaining({
    title: "Limpieza manual programada en Depto QA", body: "30/11 a las 12:30",
  }), 5);
});

it("reschedules without changing the assignment and rejects stale cancellation", async () => {
  const next = { date: current.date, time: "09:15", updatedAt: current.updatedAt.toISOString() };
  expect((await submit("reschedule", next)).status).toBe(200);
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    data: { date: next.date, time: next.time },
  }));
  expect((await submit("cancel", { updatedAt: "2026-11-29T12:00:00.000Z" })).status).toBe(409);
  expect(mocks.update).toHaveBeenCalledTimes(1);
});

it("rejects missing and invalid times when scheduling", async () => {
  const slot = { propertyId: current.propertyId, date: current.date };
  expect((await submit("schedule", slot)).status).toBe(400);
  expect((await submit("schedule", { ...slot, time: "24:00" })).status).toBe(400);
  expect(mocks.create).not.toHaveBeenCalled();
});
