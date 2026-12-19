"use client";

import { useRecipeStore } from "@/stores/recipe-store";

const USER_CACHE_PREFIXES = ["cooksnap-pages-", "cooksnap-images-"];

/**
 * Wipes all per-user client state: persisted Zustand cooking state,
 * `cooksnap*` localStorage snapshots, and service worker page/image caches.
 */
export function clearClientUserState(): void {
  useRecipeStore.getState().clear();
  try {
    const stale: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith("cooksnap")) stale.push(key);
    }
    // Collected first: removing during iteration reindexes the keys.
    for (const key of stale) localStorage.removeItem(key);
  } catch {
    // Storage can be unavailable (private mode, blocked cookies).
  }

  try {
    if (typeof window !== "undefined" && "caches" in window && window.caches) {
      void window.caches
        .keys()
        .then((names) =>
          Promise.all(
            names
              .filter((name) =>
                USER_CACHE_PREFIXES.some((prefix) => name.startsWith(prefix)),
              )
              .map((name) => window.caches.delete(name)),
          ),
        )
        .catch(() => {});
    }
  } catch {
    // Cache Storage may be blocked in restricted contexts.
  }

  try {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker.controller?.postMessage({
        type: "CLEAR_USER_CACHES",
      });
    }
  } catch {
    // Service worker messaging is best effort.
  }
}
