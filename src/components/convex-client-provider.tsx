"use client";

import { type ReactNode, useEffect, useRef } from "react";
import { ConvexReactClient, useConvexAuth, useMutation } from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { useAuth } from "@clerk/nextjs";
import { api } from "@convex/_generated/api";
import { clearClientUserState } from "@/lib/clear-client-state";

const url = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!url) throw new Error("Missing NEXT_PUBLIC_CONVEX_URL");
const convex = new ConvexReactClient(url);

function EnsureUser() {
  const { isAuthenticated } = useConvexAuth();
  const ensure = useMutation(api.users.ensure);
  useEffect(() => {
    if (isAuthenticated) void ensure({}).catch(() => {});
  }, [isAuthenticated, ensure]);
  return null;
}

/**
 * Wipes client-side state (cooking store, localStorage snapshots, and SW
 * page/image caches) on explicit sign-out and whenever Clerk confirms the
 * session is signed out while online (covering expired sessions).
 */
function ClearOnSignOut() {
  const { isSignedIn } = useAuth();
  const wasSignedIn = useRef(false);

  useEffect(() => {
    const isOnline = typeof navigator === "undefined" || navigator.onLine !== false;
    if (isSignedIn === false && (wasSignedIn.current || isOnline)) {
      clearClientUserState();
    }
    if (isSignedIn !== undefined) wasSignedIn.current = isSignedIn;
  }, [isSignedIn]);

  return null;
}

export function ConvexClientProvider({ children }: { children: ReactNode }) {
  return (
    <ConvexProviderWithClerk client={convex} useAuth={useAuth}>
      <EnsureUser />
      <ClearOnSignOut />
      {children}
    </ConvexProviderWithClerk>
  );
}
