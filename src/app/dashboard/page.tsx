"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthGuard } from "@/components/auth-guard";
import { useLiveRefresh } from "@/lib/use-live-refresh";
import { TopBar, type AppView } from "@/components/top-bar";
import { ReservationView } from "@/components/reservation-view";
import { ProfilePanel } from "@/components/profile-panel";
import { SettingsPanel } from "@/components/settings-panel";
import { Dashboard } from "@/components/dashboard";
import { PropertyCalendar } from "@/components/property-calendar";
import { PropertyCleaningView } from "@/components/property-cleaning-view";
import { GlobalCleaningView } from "@/components/global-cleaning-view";
import { PropertyAdministrationPanel } from "@/components/property-administration-panel";
import { SyncSettings } from "@/components/sync-settings";
import { GuestFormPage } from "@/components/guest-form-page";
import { TasksPanel } from "@/components/tasks-panel";
import { ReportsPanel } from "@/components/reports-panel";
import { SyncAlertsBanner } from "@/components/sync-alerts-banner";
import { AnnouncementBanner } from "@/components/announcement-banner";
import { CleanerApp } from "@/components/cleaner-app";
import { RentHomeTurnoverBoard } from "@/components/renthome-turnover-board";
import { RentHomePushControl } from "@/components/renthome-push-control";
import { DamageReportsPanel } from "@/components/damage-reports-panel";
import Link from "next/link";
import type { Property, Guest, Reservation } from "@/lib/types";

function CleanerShell({
  user,
}: {
  user: { userId: number; username: string; role: string };
}) {
  const router = useRouter();
  const handleLogout = useCallback(async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
  }, [router]);
  return <CleanerApp user={user} onLogout={handleLogout} />;
}

function AppContent({
  user,
}: {
  user: { userId: number; username: string; role: string };
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [properties, setProperties] = useState<Property[]>([]);
  const [damageAvailable, setDamageAvailable] = useState(false);
  const [guests, setGuests] = useState<Guest[]>([]);
  const [loadingProperties, setLoadingProperties] = useState(true);

  // Derive state from URL params
  const selectedPropertyId = searchParams.get("property") ? Number(searchParams.get("property")) : null;
  const selectedReservationId = searchParams.get("reservation") ? Number(searchParams.get("reservation")) : null;
  const activeView: AppView = (searchParams.get("view") as AppView) ||
    (selectedReservationId ? "guests" : selectedPropertyId ? "calendar" : "dashboard");

  // Navigate by updating URL params. The previous `month=YYYY-MM`
  // param is gone — the calendar is now a vertical multi-month stack
  // (no prev / next pagination), so there's no "active month" to
  // preserve.
  const navigate = useCallback((params: { property?: number | null; reservation?: number | null; view?: AppView }) => {
    const sp = new URLSearchParams();
    const propId = params.property !== undefined ? params.property : selectedPropertyId;
    const resId = params.reservation !== undefined ? params.reservation : (params.property !== undefined ? null : selectedReservationId);
    const view = params.view || (resId ? "guests" : propId ? "calendar" : "dashboard");

    if (propId) sp.set("property", String(propId));
    if (resId) sp.set("reservation", String(resId));
    // Only set view param if it's not the default for the context
    const defaultView = resId ? "guests" : propId ? "calendar" : "dashboard";
    if (view !== defaultView) sp.set("view", view);

    const qs = sp.toString();
    router.push(qs ? `/dashboard?${qs}` : "/dashboard");
  }, [router, selectedPropertyId, selectedReservationId]);

  // Convenience setters that update URL
  const setSelectedPropertyId = useCallback((id: number | null) => {
    navigate({ property: id, reservation: null });
  }, [navigate]);

  const setSelectedReservationId = useCallback((id: number | null) => {
    if (id) {
      // Find which property this reservation belongs to
      const prop = properties.find(p => p.reservations.some(r => r.id === id));
      navigate({ property: prop?.id || selectedPropertyId, reservation: id, view: "guests" });
    } else {
      navigate({ reservation: null });
    }
  }, [navigate, properties, selectedPropertyId]);

  const setActiveView = useCallback((view: AppView) => {
    navigate({ view });
  }, [navigate]);

  useEffect(() => {
    fetchProperties();
  }, []);

  // Multi-manager visibility: a second manager viewing the dashboard
  // should see a new direct booking (or a rename / cleaning toggle /
  // reservation edit) added by another manager without needing to log
  // out and back in. Refetch on tab focus + poll every 60 s while
  // visible — cheap, and matches the calendar's own live-refresh so
  // both surfaces stay in sync.
  useLiveRefresh(() => fetchProperties({ background: true }));

  useEffect(() => {
    if (selectedReservationId) {
      fetchGuests(selectedReservationId);
    } else {
      setGuests([]);
    }
  }, [selectedReservationId]);

  const fetchProperties = async (options?: { background?: boolean }) => {
    const showLoading = !options?.background;
    if (showLoading) setLoadingProperties(true);
    try {
      const res = await fetch("/api/properties");
      const data = await res.json();
      if (Array.isArray(data)) {
        setProperties(data);
      } else {
        console.error("Properties API returned non-array:", data);
        if (!options?.background) setProperties([]);
      }
    } catch (err) {
      console.error("Failed to fetch properties:", err);
      // A transient background-refresh failure must not erase the current
      // dashboard (or collapse its scroll position). Keep the last good data.
      if (!options?.background) setProperties([]);
    } finally {
      if (showLoading) setLoadingProperties(false);
    }
  };

  const fetchGuests = async (reservationId: number) => {
    const res = await fetch(`/api/guests?reservationId=${reservationId}`);
    const data = await res.json();
    setGuests(data);
  };

  const handleAddProperty = async (name: string) => {
    const res = await fetch("/api/properties", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (res.ok) await fetchProperties();
  };

  const handleDeleteProperty = async (id: number) => {
    await fetch(`/api/properties/${id}`, { method: "DELETE" });
    if (selectedPropertyId === id) {
      navigate({ property: null, reservation: null, view: "dashboard" });
    }
    await fetchProperties();
  };

  const handleAddReservation = async (data: {
    name: string;
    checkIn: string;
    checkOut: string;
    platform: string;
    propertyId: number;
    nightlyPrice?: number | null;
    totalPrice?: number | null;
    priceCurrency?: "BOB" | "USD";
    guaranteeAmount?: number | null;
    guaranteeCurrency?: "BOB" | "USD";
    hasParking?: boolean;
    parkingNightlyPrice?: number | null;
    parkingTotalPrice?: number | null;
    parkingCurrency?: "BOB" | "USD";
    linkedEventUid?: string;
    linkedEventPlatform?: string;
    linkedEventRole?: "claim" | "extension";
    extensionOfId?: number | null;
    parkingForCalendarEventId?: number | null;
    parkingForReservationId?: number | null;
    note?: string | null;
    bookingOriginalPropertyId?: number | null;
  }) => {
    const res = await fetch("/api/reservations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (res.ok) {
      const created = await res.json() as Reservation;
      setProperties((current) => current.map((property) =>
        property.id === created.propertyId
          ? {
              ...property,
              reservations: [...property.reservations, created].sort(
                (a, b) => a.checkIn.localeCompare(b.checkIn),
              ),
            }
          : property,
      ));
      await fetchProperties({ background: true });
      return { ok: true };
    }
    const body = await res.json().catch(() => ({} as { error?: string }));
    const errors: Record<string, string> = {
      "Overlapping reservation exists": "Ya existe una reserva para esas fechas.",
      "Overlapping booking from another platform": "Esas fechas ya están ocupadas por una reserva importada.",
      "checkOut must be after checkIn": "La fecha de salida debe ser posterior a la fecha de entrada.",
    };
    return {
      ok: false,
      error: errors[body?.error || ""] || body?.error || `No se pudo guardar la reserva (${res.status}).`,
    };
  };

  const handleUpdateReservation = async (
    id: number,
    data: {
      name?: string;
      propertyId?: number;
      checkIn?: string;
      checkOut?: string;
      platform?: string;
      tgGroupUrl?: string | null;
      waGroupUrl?: string | null;
      groupName?: string | null;
      phone?: string | null;
      nightlyPrice?: number | null;
      totalPrice?: number | null;
      priceCurrency?: "BOB" | "USD";
      guaranteeAmount?: number | null;
      guaranteeCurrency?: "BOB" | "USD";
      hasParking?: boolean;
      parkingNightlyPrice?: number | null;
      parkingTotalPrice?: number | null;
      parkingCurrency?: "BOB" | "USD";
      note?: string | null;
      bookingOriginalPropertyId?: number | null;
      settledManually?: boolean;
    }
  ) => {
    const res = await fetch(`/api/reservations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (res.ok) {
      await fetchProperties();
      return { ok: true as const };
    }
    const errBody = await res.json().catch(() => ({} as { error?: string }));
    return { ok: false as const, error: errBody?.error || `Request failed (${res.status})` };
  };

  const handleCancelReservation = async (id: number, reason?: string, refunds?: Array<{ amount: number; currency: "BOB" | "USD"; paymentMethod: string; paidBy: "deysi" | "milton" }>) => {
    const res = await fetch(`/api/reservations/${id}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: reason || null, refunds: refunds || [] }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({} as { error?: string }));
      return { ok: false as const, error: body?.error || `Request failed (${res.status})` };
    }
    if (selectedReservationId === id) setSelectedReservationId(null);
    await fetchProperties({ background: true });
    return { ok: true as const };
  };

  const handleUpdateProperty = async (id: number, data: { name?: string; minNights?: number; checkInTime?: string; checkOutTime?: string; bookingWindow?: number; isPaused?: boolean }) => {
    await fetch(`/api/properties/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    await fetchProperties();
  };

  const handleDeleteReservation = async (id: number) => {
    const res = await fetch(`/api/reservations/${id}`, { method: "DELETE" });
    if (!res.ok) {
      const body = await res.json().catch(() => ({} as { error?: string }));
      return {
        ok: false as const,
        error: body?.error || `Request failed (${res.status})`,
      };
    }
    if (selectedReservationId === id) setSelectedReservationId(null);
    await fetchProperties();
    return { ok: true as const };
  };

  const handleDeleteGuest = async (id: number) => {
    await fetch(`/api/guests/${id}`, { method: "DELETE" });
    if (selectedReservationId) {
      await fetchGuests(selectedReservationId);
      await fetchProperties();
    }
  };

  const handleUpdateParent = async (childId: number, parentId: number | null) => {
    await fetch(`/api/guests/${childId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parentId }),
    });
    if (selectedReservationId) {
      await fetchGuests(selectedReservationId);
    }
  };

  const handleUpdateGuest = async (id: number, fields: Partial<Guest>) => {
    const res = await fetch(`/api/guests/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields),
    });
    if (!res.ok) {
      // Surfaces 400 (validation) so per-guest UI states like the
      // RT-25.13 phone-error indicator can react. Existing call sites
      // already wrap calls in try/catch — see notes / phone blur
      // handlers in guest-cards.tsx.
      throw new Error(`Update failed: ${res.status}`);
    }
    if (selectedReservationId) {
      await fetchGuests(selectedReservationId);
    }
  };

  const handleGuestsUpdated = useCallback(() => {
    if (selectedReservationId) {
      fetchGuests(selectedReservationId);
      fetchProperties();
    }
  }, [selectedReservationId]);

  const handleLogout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
  };

  const handleSelectProperty = (id: number | null) => {
    if (id === null) {
      navigate({ property: null, reservation: null, view: "dashboard" });
    } else {
      navigate({ property: id, reservation: null, view: activeView === "dashboard" || activeView === "booking" ? "calendar" : activeView });
    }
  };

  const handleSelectReservation = (id: number) => {
    const prop = properties.find(p => p.reservations.some(r => r.id === id));
    navigate({ property: prop?.id || selectedPropertyId, reservation: id, view: "guests" });
  };

  const selectedProperty = properties.find(p => p.id === selectedPropertyId);
  const selectedReservation = selectedProperty?.reservations.find(r => r.id === selectedReservationId);
  const operationalProperties = properties.filter((property) => !property.isPaused);
  const cleaningProperties = operationalProperties.filter(({ financialModel }) => financialModel !== "parking");

  const renderContent = () => {
    // Global views (no property selected)
    const isSuperAdmin = user.role === "superadmin";

    // Admin / Tasks pages are operator-grade (cron URL with secret,
    // cross-property sync log, force-toggle of auto-sync). Hide their
    // entry in the avatar menu AND gate the render itself, so a
    // non-admin who pastes ?view=tasks into the URL bar still gets
    // bounced to the dashboard.
    if (activeView === "settings") {
      if (!isSuperAdmin) {
        return <div className="mx-auto max-w-2xl text-center text-sm text-[var(--ink-3)]">Admin only.</div>;
      }
      return (
        <div className="mx-auto max-w-2xl">
          <SettingsPanel
            userRole={user.role}
            onClose={() => navigate({ view: selectedPropertyId ? "calendar" : "dashboard" })}
          />
        </div>
      );
    }

    if (activeView === "profile") {
      return <ProfilePanel />;
    }

    if (activeView === "tasks") {
      if (!isSuperAdmin) {
        return <div className="mx-auto max-w-2xl text-center text-sm text-[var(--ink-3)]">Admin only.</div>;
      }
      return <TasksPanel />;
    }

    if (activeView === "damage") return null;

    if (activeView === "reports") {
      // Reports follows the dashboard's selected property: when one is
      // picked, the panel shows that property's pipeline; with no
      // property selected, the panel shows a meaningful aggregate
      // across every property in `properties`.
      return <ReportsPanel property={selectedProperty?.isPaused ? null : selectedProperty ?? null} properties={operationalProperties} />;
    }

    if (activeView === "booking") {
      return (
        <Dashboard
          mode="booking"
          properties={operationalProperties}
          loadingProperties={loadingProperties}
          selectedProperty={null}
          onSelectProperty={handleSelectProperty}
          onSelectReservation={handleSelectReservation}
          onAddReservation={handleAddReservation}
          onUpdateReservation={handleUpdateReservation}
          onCancelReservation={handleCancelReservation}
          onUpdateProperty={handleUpdateProperty}
          onRefresh={fetchProperties}
        />
      );
    }

    // Cleaning is dual-mode like Reports: cross-property when no
    // property selected, per-property when one is. The per-property
    // branch lives below in the property switch — this top-level
    // check only handles the global case so the Cleaning tab never
    // bounces the user into a forced-property selection.
    if (activeView === "cleaning" && !selectedProperty) {
      if (isSuperAdmin) return <RentHomeTurnoverBoard administrator fallback={<GlobalCleaningView properties={cleaningProperties} />} />;
      return <GlobalCleaningView properties={cleaningProperties} />;
    }

    // Property views
    if (selectedProperty) {
      switch (activeView) {
        case "calendar":
          return (
            <PropertyCalendar
              key={`cal-${selectedProperty.id}`}
              property={selectedProperty}
              properties={properties}
              onSelectReservation={handleSelectReservation}
              onAddReservation={handleAddReservation}
            />
          );
        case "cleaning":
          return (
            <PropertyCleaningView
              key={`clean-${selectedProperty.id}`}
              property={selectedProperty}
              properties={properties}
              onCleaningEnabledChanged={fetchProperties}
            />
          );
        case "sync":
          return (
            <div className="space-y-4">
              {selectedProperty.financialModel !== "parking" && (isSuperAdmin || selectedProperty.financialModel === "owner_fee") && <PropertyAdministrationPanel
                key={selectedProperty.id}
                property={selectedProperty}
                editable={isSuperAdmin || selectedProperty.userId === user.userId}
                onSaved={fetchProperties}
              />}
            <SyncSettings
              key={`sync-${selectedProperty.id}`}
              propertyId={selectedProperty.id}
              propertyName={selectedProperty.name}
              properties={properties}
              minNights={selectedProperty.minNights || 3}
              checkInTime={selectedProperty.checkInTime || "14:00"}
              checkOutTime={selectedProperty.checkOutTime || "11:00"}
              bookingWindow={selectedProperty.bookingWindow || 365}
              isPaused={Boolean(selectedProperty.isPaused)}
              isParking={selectedProperty.financialModel === "parking"}
              ownerUserId={selectedProperty.userId}
              onUpdateProperty={handleUpdateProperty}
              onDeleteProperty={handleDeleteProperty}
            />
            </div>
          );
        case "guest-form":
          return (
            <GuestFormPage
              key={`guest-form-${selectedProperty.id}`}
              propertyId={selectedProperty.id}
              propertyName={selectedProperty.name}
            />
          );
        case "guests":
          if (selectedReservation) {
            return (
              <ReservationView
                key={selectedReservation.id}
                reservation={selectedReservation}
                propertyId={selectedProperty.id}
                propertyName={selectedProperty.name}
                relatedReservations={selectedProperty.reservations}
              />
            );
          }
          // Show reservation list for this property
          return (
            <Dashboard
              properties={properties}
              selectedProperty={selectedProperty}
              onSelectProperty={handleSelectProperty}
              onSelectReservation={handleSelectReservation}
              onAddReservation={handleAddReservation}
              onUpdateReservation={handleUpdateReservation}
              onCancelReservation={handleCancelReservation}
              onUpdateProperty={handleUpdateProperty}
            />
          );
        default:
          return (
            <PropertyCalendar
              key={`cal-${selectedProperty.id}`}
              property={selectedProperty}
              properties={properties}
              onSelectReservation={handleSelectReservation}
              onAddReservation={handleAddReservation}
            />
          );
      }
    }

    // Dashboard (no property selected)
    return (
      <Dashboard
        properties={operationalProperties}
        loadingProperties={loadingProperties}
        selectedProperty={null}
        onSelectProperty={handleSelectProperty}
        onSelectReservation={handleSelectReservation}
        onAddReservation={handleAddReservation}
        onUpdateReservation={handleUpdateReservation}
        onCancelReservation={handleCancelReservation}
        onAddProperty={handleAddProperty}
        onUpdateProperty={handleUpdateProperty}
        onRefresh={fetchProperties}
      />
    );
  };

  const masterDashboard = activeView === "dashboard" && !selectedPropertyId;
  const damagePanel = <DamageReportsPanel administrator visible={activeView === "damage"} onAccess={setDamageAvailable} />;

  return (
    <div className="editorial flex h-dvh flex-col overflow-hidden bg-[var(--bg)]">
      <AnnouncementBanner />
      <TopBar
        properties={properties}
        selectedPropertyId={selectedPropertyId}
        activeView={activeView}
        onSelectProperty={handleSelectProperty}
        onChangeView={setActiveView}
        onNavigate={navigate}
        onOpenReservation={(propId, resId) =>
          navigate({ property: propId, reservation: resId, view: "guests" })
        }
        username={user.username}
        userRole={user.role}
        damageAvailable={damageAvailable}
        onLogout={handleLogout}
      />
      <SyncAlertsBanner />
      {activeView === "booking" && <div className="px-3 pt-3 sm:px-6 lg:px-8"><RentHomePushControl /></div>}
      <main
        className={`min-h-0 flex-1 px-3 pb-3 sm:px-6 sm:pb-6 lg:px-8 lg:pb-8 ${masterDashboard ? "overflow-hidden" : "overflow-y-auto"}`}
        style={{ scrollbarGutter: "stable" }}
      >
        {loadingProperties && properties.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--line-2)] border-t-sky-400" />
          </div>
        ) : (
          /* The calendar's frozen header pins to top:0 of <main>, so
             <main> must have NO top padding for that view. Every other
             view gets the standard top breathing room here. */
          <div className={`${masterDashboard ? "flex h-full min-h-0 flex-col" : ""} ${activeView === "calendar" ? "" : "pt-3 sm:pt-6 lg:pt-8"}`}>
            {masterDashboard ? <>
              <div className="max-h-[35dvh] shrink-0 overflow-y-auto">{damagePanel}</div>
              <div className="min-h-0 flex-1">{renderContent()}</div>
            </> : <>{damagePanel}{renderContent()}</>}
          </div>
        )}
      </main>
    </div>
  );
}

function CleaningSupervisorDashboard() {
  const showDamage = useSearchParams().get("view") === "damage";
  return <main className="editorial min-h-screen bg-[var(--bg)] px-3 py-5 text-[var(--ink)] sm:px-6">
    <div className="mx-auto max-w-3xl">
      <nav aria-label="Supervisión de limpieza" className="mb-5 flex flex-wrap gap-2 border-b border-[var(--line)] pb-3">
        {[{ name: "Limpiezas", href: "/dashboard", active: !showDamage }, { name: "Reportes de daños", href: "/dashboard?view=damage", active: showDamage }].map((item) =>
          <Link key={item.href} href={item.href} aria-current={item.active ? "page" : undefined} className={`rounded-lg px-3 py-2 text-sm font-semibold ${item.active ? "bg-[var(--brand-navy)] text-white" : "hover:bg-[var(--bg-3)]"}`}>
            {item.name}
          </Link>
        )}
      </nav>
      {showDamage ? <DamageReportsPanel administrator={false} /> : <RentHomeTurnoverBoard />}
      <button type="button" className="min-h-11 px-2 text-sm underline underline-offset-4" onClick={async () => {
        await fetch("/api/auth/logout", { method: "POST" });
        window.location.assign("/login");
      }}>Cerrar sesión</button>
    </div>
  </main>;
}

export default function DashboardPage() {
  return (
    <Suspense fallback={<div className="editorial flex h-screen items-center justify-center bg-[var(--bg)] text-[var(--ink-3)]">Loading...</div>}>
      <AuthGuard>
        {(user) =>
          user.role === "cleaning_supervisor" ? (
            <CleaningSupervisorDashboard />
          ) : user.role === "cleaner" ? (
            <CleanerShell user={user} />
          ) : (
            <AppContent user={user} />
          )
        }
      </AuthGuard>
    </Suspense>
  );
}
