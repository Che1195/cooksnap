"use client";

import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { useConvex } from "convex/react";
import type { ConnectionState } from "convex/browser";

/**
 * Prefix chosen so `ClearOnSignOut` (see
 * `src/components/convex-client-provider.tsx`), which sweeps every
 * localStorage key starting with `cooksnap`, wipes snapshots on sign-out.
 *
 * The Clerk user id goes in the key as well: two accounts on one device share
 * a localStorage origin, and without it the second one reads the first one's
 * shopping list offline. A null id (signed out, or Clerk still loading) means
 * no key at all — neither read nor write.
 */
const PREFIX = "cooksnap:snapshot:";

function readSnapshot<T>(storageKey: string | null): T | undefined {
  if (storageKey === null || typeof window === "undefined") return undefined;
  try {
    const raw = localStorage.getItem(storageKey);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    /* unavailable or corrupt storage — fall back to the live query */
    return undefined;
  }
}

function isBrowserOnline(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine !== false;
}

/**
 * Treat the initial cold-start WebSocket handshake while the browser is online
 * as connecting rather than offline, so the banner does not flash on page load.
 */
export function isConnectionDisconnected(
  state: Partial<ConnectionState>,
  browserOnline: boolean,
): boolean {
  if (!browserOnline) return true;
  if (state.isWebSocketConnected) return false;
  if (state.hasEverConnected === false && (state.connectionRetries ?? 0) === 0) {
    return false;
  }
  return true;
}

/**
 * Mirrors a live Convex query into localStorage and serves the last saved copy
 * while the socket is down and the query has nothing to give.
 *
 * `offline` means the saved copy is selected because the socket is down and
 * live data is undefined. Live data always wins over the snapshot.
 * `disconnected` means the socket is down, even when live data remains in memory.
 * Callers use it to show the banner and disable mutating controls.
 */
export function useOfflineSnapshot<T>(
  key: string,
  live: T | undefined,
): { data: T | undefined; offline: boolean; disconnected: boolean } {
  const convex = useConvex();
  const { userId } = useAuth();
  const storageKey = userId ? `${PREFIX}${userId}:${key}` : null;
  const [disconnected, setDisconnected] = useState(() =>
    isConnectionDisconnected(convex.connectionState(), isBrowserOnline()),
  );

  useEffect(() => {
    if (storageKey === null || live === undefined) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(live));
    } catch {
      /* quota exceeded or storage blocked — the snapshot is best effort */
    }
  }, [storageKey, live]);

  useEffect(() => {
    const sync = (state: Partial<ConnectionState> = convex.connectionState()) => {
      setDisconnected(isConnectionDisconnected(state, isBrowserOnline()));
    };
    sync();
    const unsubscribe =
      typeof convex.subscribeToConnectionState === "function"
        ? convex.subscribeToConnectionState((state) => sync(state))
        : undefined;
    const handleNetworkChange = () => sync();
    window.addEventListener("online", handleNetworkChange);
    window.addEventListener("offline", handleNetworkChange);
    return () => {
      unsubscribe?.();
      window.removeEventListener("online", handleNetworkChange);
      window.removeEventListener("offline", handleNetworkChange);
    };
  }, [convex]);

  const offline = disconnected && live === undefined;
  // Read the latest saved copy when falling back or switching users.
  const stored = useMemo(() => offline ? readSnapshot<T>(storageKey) : undefined, [offline, storageKey]);
  return { data: live ?? stored, offline, disconnected };
}
