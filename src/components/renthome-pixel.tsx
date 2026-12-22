"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

const pixelId = "1709758090637569";
type Pixel = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  push?: Pixel;
  queue?: unknown[][];
  loaded?: boolean;
  version?: string;
  disablePushState?: boolean;
};
const browser = () => window as typeof window & { fbq?: Pixel; _fbq?: Pixel };
let initialized = false;
let lastPage: string | undefined;

function getPixel() {
  if (typeof window === "undefined") return null;
  const publicSite = window.location.hostname === "renthome.deptosbo.com";
  const localTest = process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_RENTHOME_PIXEL_TEST === "1";
  if (!publicSite && !localTest) return null;
  const target = browser();
  if (!target.fbq) {
    const queue: unknown[][] = [];
    const fbq: Pixel = (...args) => {
      if (fbq.callMethod) fbq.callMethod(...args);
      else queue.push(args);
    };
    // RentHome sends PageView on route changes, including SPA navigation.
    Object.assign(fbq, { push: fbq, queue, loaded: true, version: "2.0", disablePushState: true });
    target.fbq = target._fbq = fbq;
    if (publicSite) {
      const script = document.createElement("script");
      script.async = true;
      script.src = "https://connect.facebook.net/en_US/fbevents.js";
      document.head.append(script);
    }
  }
  if (!initialized) {
    target.fbq.disablePushState = true;
    target.fbq("set", "autoConfig", false, pixelId);
    target.fbq("init", pixelId);
    initialized = true;
  }
  return target.fbq;
}

function pageView() {
  const pixel = getPixel();
  if (pixel && lastPage !== window.location.pathname) {
    lastPage = window.location.pathname;
    pixel("trackSingle", pixelId, "PageView");
  }
  return pixel;
}

export function RentHomePixel() {
  const pathname = usePathname();
  useEffect(() => { pageView(); }, [pathname]);
  return null;
}

export function trackRentHomeEvent(event: "ViewContent" | "InitiateCheckout" | "Lead", ids: number[], name: string, totalMinor?: number) {
  try {
    pageView()?.("trackSingle", pixelId, event, {
      content_ids: ids.map(String),
      content_name: name,
      content_type: "product",
      ...(totalMinor == null ? {} : { value: totalMinor / 100, currency: "BOB" }),
    });
  } catch {
    // Booking remains available if browser privacy settings block analytics.
  }
}
