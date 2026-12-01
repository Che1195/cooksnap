"use client";

import { useEffect } from "react";

/**
 * Offline bootstrap: registers the service worker (production only — the SW
 * would fight HMR in dev).
 *
 * Replaying queued offline writes is gone: offline views render read-only
 * per-user snapshots from localStorage while mutating controls stay disabled.
 */
export function OfflineSupport() {
  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch((e) => {
        console.error("Service worker registration failed:", e);
      });
    }
  }, []);

  return null;
}
