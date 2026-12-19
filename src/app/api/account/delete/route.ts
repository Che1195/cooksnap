import { NextResponse } from "next/server";
import { auth, clerkClient } from "@clerk/nextjs/server";
import { fetchMutation } from "convex/nextjs";
import { api } from "@convex/_generated/api";
import { getConvexToken } from "@/lib/convex/server";
import { getServerProofSecret, signServerProof } from "@/lib/server-proof";

function isClerkNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  return (error as { status?: unknown }).status === 404;
}

export async function POST() {
  const session = await auth();
  const userId = session.userId;
  const token = userId ? await getConvexToken(session) : null;
  if (!userId || !token) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const serverSecret = getServerProofSecret();
  if (!serverSecret) {
    return NextResponse.json(
      { error: "Account deletion is not configured." },
      { status: 500 },
    );
  }

  // Durably record pending deletion and purge Convex data while the Clerk
  // identity can still authorize the purge. Retries are idempotent.
  try {
    await fetchMutation(api.users.deleteAccount, {}, { token });
  } catch {
    return NextResponse.json(
      { error: "Failed to delete account data" },
      { status: 500 },
    );
  }

  try {
    const client = await clerkClient();
    await client.users.deleteUser(userId);
  } catch (error) {
    if (!isClerkNotFound(error)) {
      return NextResponse.json(
        {
          error:
            "Your data was removed but the sign-in account could not be deleted. Sign in again and retry.",
        },
        { status: 500 },
      );
    }
  }

  // Mark the durable deletion record completed. If this best-effort update
  // fails, the pending record still blocks reprovisioning and writes.
  try {
    const serverProof = await signServerProof(
      "account:complete-deletion",
      userId,
      userId,
      serverSecret,
    );
    await fetchMutation(
      api.users.completeAccountDeletion,
      { serverProof },
      { token },
    );
  } catch (error) {
    console.error(
      "Failed to mark account deletion completed:",
      error instanceof Error ? error.name : "UnknownError",
    );
  }

  return NextResponse.json({ success: true });
}
