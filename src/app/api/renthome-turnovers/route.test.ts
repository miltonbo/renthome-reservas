import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, PATCH, POST } from "./route";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  listTurnovers: vi.fn(),
  create: vi.fn(),
  updateMany: vi.fn(),
  ensureTurnover: vi.fn(),
  upsert: vi.fn(),
  findUnique: vi.fn(),
  deleteMany: vi.fn(),
  resetCleaning: vi.fn(),
  savePerson: vi.fn(),
  assignPerson: vi.fn(),
  notify: vi.fn(),
  propertyList: vi.fn(),
}));

vi.mock("next/server", () => ({ after: (send: () => Promise<void>) => send() }));
vi.mock("@/lib/auth", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/renthome", () => ({ rentHomeOwner: () => 1 }));
vi.mock("@/lib/renthome-turnovers", () => ({ listTurnovers: mocks.listTurnovers }));
vi.mock("@/lib/renthome-push", () => ({
  supervisorRole: "cleaning_supervisor",
  isRentHomeOperator: (id: number) => id === 1,
  notifyRentHome: mocks.notify,
  pushConfig: () => true,
}));
vi.mock("@/lib/prisma", () => {
  const db = {
    cleaningTurnover: { create: mocks.create, updateMany: mocks.updateMany, upsert: mocks.ensureTurnover,
      findUnique: mocks.findUnique, deleteMany: mocks.deleteMany },
    cleaningRecord: { upsert: mocks.upsert, updateMany: mocks.resetCleaning },
    cleaner: { upsert: mocks.savePerson, findMany: async () => [] },
    cleaningWorkAssignment: { upsert: mocks.assignPerson },
    pushSubscription: { count: async () => 0 },
    property: { findMany: mocks.propertyList },
    rentHomeManualCleaning: { findMany: async () => [] },
  };
  return { prisma: { ...db, $transaction: (fn: (tx: typeof db) => unknown) => fn(db) } };
});

function submit(action: "checkout" | "ready" | "undo-checkout" | "reopen", date = "2026-11-27", stay?: object) {
  return POST(new Request("http://localhost/api/renthome-turnovers", {
    method: "POST", body: JSON.stringify({ propertyId: 5, date, action, stay }),
  }));
}

function assign(name: string) {
  return PATCH(new Request("http://localhost/api/renthome-turnovers", {
    method: "PATCH", body: JSON.stringify({ propertyId: 5, date: "2026-11-27", name }),
  }));
}

describe("RentHome cleaning handoff", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-27T19:59:59Z"));
    mocks.notify.mockResolvedValue(undefined);
    mocks.updateMany.mockResolvedValue({ count: 0 });
    mocks.getSession.mockResolvedValue({ userId: 1, role: "user" });
    mocks.listTurnovers.mockResolvedValue([{ id: 5, name: "Sky Elite 528", scheduled: true, checkoutAt: null, readyAt: null }]);
  });

  afterEach(() => vi.useRealTimers());

  it("notifies supervisors once even when a concurrent checkout wins", async () => {
    mocks.create.mockResolvedValueOnce({}).mockRejectedValueOnce({ code: "P2002" });
    const result = await Promise.all([submit("checkout"), submit("checkout")]);
    expect(result.map((response) => response.status)).toEqual([200, 200]);
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith("supervisors", expect.objectContaining({
      title: "Ya se puede iniciar la limpieza de Sky Elite 528", body: "",
    }), 5);
  });

  it("dispatches another property-specific notice after a checkout is undone and reconfirmed", async () => {
    const checkoutAt = new Date("2026-11-27T14:00:00Z");
    const room = { id: 5, name: "Sky Elite 528", scheduled: true, checkoutAt: null, readyAt: null };
    mocks.listTurnovers.mockResolvedValueOnce([room]).mockResolvedValueOnce([{ ...room, checkoutAt }]).mockResolvedValueOnce([room]);
    mocks.create.mockResolvedValue({});
    mocks.findUnique.mockResolvedValue({ checkoutAt, readyAt: null, readyBy: null });
    mocks.deleteMany.mockResolvedValue({ count: 1 });

    expect((await submit("checkout")).status).toBe(200);
    expect((await submit("undo-checkout")).status).toBe(200);
    expect((await submit("checkout")).status).toBe(200);
    expect(mocks.notify.mock.calls.map(([, message]) => message.title)).toEqual([
      "Ya se puede iniciar la limpieza de Sky Elite 528",
      "Se desmarcó la salida de Sky Elite 528",
      "Ya se puede iniciar la limpieza de Sky Elite 528",
    ]);
  });

  it("lets only supervisors mark ready after checkout and notifies administration once", async () => {
    expect((await submit("ready")).status).toBe(403);
    mocks.getSession.mockResolvedValue({ userId: 2, role: "cleaning_supervisor" });
    expect((await submit("checkout")).status).toBe(403);
    expect((await submit("ready")).status).toBe(409);
    mocks.listTurnovers.mockResolvedValue([{ id: 5, name: "Sky Elite 528", scheduled: true, checkoutAt: new Date(), readyAt: null }]);
    mocks.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    expect((await submit("ready")).status).toBe(200);
    expect((await submit("ready")).status).toBe(200);
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith("administrators", expect.objectContaining({
      title: "Sky Elite 528 limpio y listo", body: "", path: "/dashboard?view=cleaning&turnoverDate=2026-11-27&turnoverTab=ready#renthome-turnovers",
    }), 5);
  });

  it("rejects completion at the scheduled checkout time without a confirmed departure", async () => {
    mocks.getSession.mockResolvedValue({ userId: 2, role: "cleaning_supervisor" });
    mocks.listTurnovers.mockResolvedValue([{ id: 5, name: "Sky Elite 528", scheduled: true, release: "scheduled", checkoutAt: null, readyAt: null }]);
    expect((await submit("ready")).status).toBe(409);
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("rejects actions outside the scheduled date and property scope", async () => {
    expect((await submit("checkout", "2026-11-28")).status).toBe(400);
    mocks.listTurnovers.mockResolvedValue([]);
    expect((await submit("checkout")).status).toBe(404);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("opens advance checkout at 16:00 Bolivia time and records it against tomorrow’s cleaning", async () => {
    const tomorrow = "2026-11-28";
    const room = { id: 5, name: "QA", scheduled: true, checkoutAt: null, readyAt: null,
      departure: { channel: "direct" }, occupancy: "checkout-pending", departureMatches: true };
    mocks.listTurnovers.mockResolvedValue([room]);
    const agenda = new Request(`http://localhost/api/renthome-turnovers?date=${tomorrow}`);
    const departure = new Request(`http://localhost/api/renthome-turnovers?date=${tomorrow}&checkoutProperty=5&reservationId=12`);
    expect(await (await GET(agenda)).json()).toMatchObject({ checkoutThrough: "2026-11-27" });
    expect(await (await GET(departure)).json()).toEqual({ state: "unavailable" });
    expect((await submit("checkout", tomorrow)).status).toBe(400);

    const releasedAt = new Date("2026-11-27T20:00:00Z");
    vi.setSystemTime(releasedAt);
    expect(await (await GET(agenda)).json()).toMatchObject({ checkoutThrough: tomorrow });
    expect(await (await GET(departure)).json()).toEqual({ state: "pending" });
    expect((await submit("checkout", tomorrow)).status).toBe(200);
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith({ data: { propertyId: 5, date: tomorrow, checkoutAt: releasedAt, checkoutBy: 1 } });
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith("supervisors", expect.objectContaining({
      title: "Salida confirmada para la limpieza de mañana en QA",
      path: `/dashboard?view=cleaning&turnoverDate=${tomorrow}#renthome-turnovers`,
    }), 5);

    mocks.listTurnovers.mockResolvedValue([{ ...room, checkoutAt: releasedAt }]);
    mocks.deleteMany.mockResolvedValue({ count: 1 });
    expect((await submit("undo-checkout", tomorrow)).status).toBe(200);
  });

  it("restricts early confirmation to guest departures on the next calendar day", async () => {
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z")); // 20:00 on November 30 in Bolivia
    expect((await submit("checkout", "2026-12-01")).status).toBe(409);
    expect((await submit("checkout", "2026-12-02")).status).toBe(400);
    mocks.getSession.mockResolvedValue({ userId: 2, role: "cleaning_supervisor" });
    expect((await submit("checkout", "2026-12-01")).status).toBe(403);
    expect((await submit("ready", "2026-12-01")).status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("lets supervision retract completion while preserving checkout, and prevents administrators undoing a ready room", async () => {
    const checkoutAt = new Date("2026-11-27T14:00:00Z");
    const readyAt = new Date("2026-11-27T15:00:00Z");
    mocks.listTurnovers.mockResolvedValue([{ id: 5, name: "Sky Elite 528", scheduled: true, checkoutAt, readyAt }]);
    mocks.findUnique.mockResolvedValue({ checkoutAt, readyAt, readyBy: 2 });
    expect((await submit("undo-checkout")).status).toBe(409);
    expect((await submit("reopen")).status).toBe(403);
    mocks.getSession.mockResolvedValue({ userId: 2, role: "cleaning_supervisor" });
    mocks.updateMany.mockResolvedValue({ count: 1 });
    expect((await submit("reopen")).status).toBe(200);
    expect(mocks.deleteMany).not.toHaveBeenCalled();
    expect(mocks.updateMany).toHaveBeenCalledWith({ where: { propertyId: 5, date: "2026-11-27", checkoutAt, readyAt },
      data: { readyAt: null, readyBy: null } });
    expect(mocks.resetCleaning).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ doneAt: readyAt, doneByUserId: 2 }),
      data: expect.objectContaining({ status: "pending" }),
    }));
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith("administrators", expect.objectContaining({ title: "Limpieza pendiente en Sky Elite 528" }), 5);
  });

  it("does not mark a checkout for an arrival-only room", async () => {
    mocks.listTurnovers.mockResolvedValue([{ id: 5, scheduled: false, checkoutAt: null, readyAt: null, occupancy: "arrival-pending" }]);
    expect((await submit("checkout")).status).toBe(409);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("validates the specific departing stay for the calendar confirmation and shares its state", async () => {
    const target = { reservationId: 12 };
    const url = "http://localhost/api/renthome-turnovers?checkoutProperty=5&reservationId=12";
    const room = { id: 5, name: "QA", scheduled: true, checkoutAt: null, readyAt: null, departure: { channel: "booking" } };
    mocks.listTurnovers.mockResolvedValueOnce([{ ...room, departureMatches: false }])
      .mockResolvedValue([{ ...room, departureMatches: true }]);
    expect((await submit("checkout", "2026-11-27", target)).status).toBe(409);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(await (await GET(new Request(url))).json()).toEqual({ state: "pending" });
    expect((await submit("checkout", "2026-11-27", target)).status).toBe(200);
    expect(mocks.listTurnovers).toHaveBeenLastCalledWith(1, "2026-11-27", 1, { propertyId: 5, checkoutStay: target });
    expect(mocks.notify).toHaveBeenCalledTimes(1);
  });

  it("confirms real departures without a cleaning and skips the cleaning notice", async () => {
    mocks.listTurnovers.mockResolvedValue([{ id: 5, name: "QA", scheduled: false, checkoutAt: null, readyAt: null,
      departure: { channel: "direct" }, occupancy: "checkout-pending" }]);
    expect((await submit("checkout")).status).toBe(200);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("requests guest details exclusively for a superadministrator", async () => {
    for (const [role, includeGuests] of [["superadmin", true], ["user", false], ["cleaning_supervisor", false]] as const) {
      mocks.getSession.mockResolvedValue({ userId: 1, role });
      expect((await GET(new Request("http://localhost/api/renthome-turnovers"))).status).toBe(200);
      expect(mocks.listTurnovers).toHaveBeenLastCalledWith(1, "2026-11-27", role === "cleaning_supervisor" ? undefined : 1, { includeGuests });
    }
  });

  it("reuses the normalized owner-scoped profile and assigns it before checkout", async () => {
    expect((await assign("Ana Perez")).status).toBe(403);
    mocks.getSession.mockResolvedValue({ userId: 2, role: "cleaning_supervisor" });
    expect((await assign("Ana")).status).toBe(400);
    mocks.savePerson.mockResolvedValue({ id: 8, name: "Ana Perez" });
    expect((await assign(" ÁNA   Pérez ")).status).toBe(200);
    expect(mocks.savePerson).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: { ownerUserId_normalizedName: { ownerUserId: 1, normalizedName: "ana perez" } },
    }));
    expect(mocks.assignPerson).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: { propertyId_date: { propertyId: 5, date: "2026-11-27" } },
      update: expect.objectContaining({ cleanerId: 8, assignedBy: 2 }),
    }));
  });
});
