"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BellRing } from "lucide-react";

const endpoint = "/api/renthome-push";
type State = "checking" | "active" | "gesture" | "denied" | "unsupported" | "unconfigured" | "error" | "forbidden";

export function RentHomePushControl({ required = false }: { required?: boolean }) {
  const [state, setState] = useState<State>("checking");
  const autoPrompted = useRef(false);
  const running = useRef(false);

  const connect = useCallback(async (gesture = false) => {
    if (running.current) return;
    running.current = true;
    try {
      const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
      // Call inside the click callback, before an await can consume the gesture.
      const explicitPermission = supported && gesture && Notification.permission === "default"
        ? Notification.requestPermission() : undefined;
      const registration = supported ? await navigator.serviceWorker.getRegistration() : null;
      const current = await registration?.pushManager.getSubscription();
      const query = new URLSearchParams(current ? { endpoint: current.endpoint } : {});
      const response = await fetch(endpoint + "?" + query, { cache: "no-store" });
      if (response.status === 403) return setState("forbidden");
      if (!response.ok) return setState("error");
      const { publicKey, registered } = await response.json();
      if (!publicKey) return setState("unconfigured");
      if (!supported) return setState("unsupported");

      let permission = explicitPermission ? await explicitPermission : Notification.permission;
      if (permission === "default" && !autoPrompted.current && !gesture) {
        autoPrompted.current = true;
        permission = await Notification.requestPermission().catch(() => "default" as const);
      }
      if (permission !== "granted") return setState(permission === "denied" ? "denied" : "gesture");
      if (registered && current) return setState("active");
      await navigator.serviceWorker.register("/renthome-push-sw.js");
      const active = await navigator.serviceWorker.ready;
      const keyBytes = Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")), (value) => value.charCodeAt(0));
      const subscription = current ?? await active.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: keyBytes,
      });
      const saved = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(subscription.toJSON()),
      });
      setState(saved.ok ? "active" : "error");
    } catch {
      setState("error");
    } finally {
      running.current = false;
    }
  }, []);

  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") void connect(); };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [connect]);

  if (state === "active" || state === "checking" || state === "forbidden" || (!required && state === "unconfigured")) return null;
  const message = state === "unsupported" ? "Este navegador no puede recibir avisos. En iPhone, abre DeptosBO desde la pantalla de inicio."
    : state === "unconfigured" ? "El servidor aún no tiene configuradas las notificaciones. Avísale a administración."
    : state === "error" ? "DeptosBO no pudo registrar este dispositivo. Vuelve a intentarlo."
    : state === "denied" ? "Debes permitir las notificaciones de DeptosBO en los ajustes del navegador o del dispositivo."
    : "Debes aceptar las notificaciones para recibir los avisos de limpieza.";

  return <div role="alert" className="grid grid-cols-[auto_1fr] items-start gap-x-2 gap-y-2 rounded-lg border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-[var(--ink)]">
    <BellRing size={16} aria-hidden="true" className="mt-0.5" />
    <span><strong>Notificaciones requeridas.</strong> {message}</span>
    {(state === "gesture" || state === "error") && <button type="button" onClick={() => void connect(true)}
      className="col-start-2 min-h-11 justify-self-start rounded-md border border-red-500/50 px-3 font-semibold hover:bg-red-500/10">
      {state === "gesture" ? "Solicitar permiso" : "Volver a intentar"}
    </button>}
  </div>;
}
