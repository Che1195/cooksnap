import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), clerkClient: vi.fn() }));
vi.mock("convex/nextjs", () => ({ fetchMutation: vi.fn() }));
vi.mock("@/lib/convex/server", () => ({ getConvexToken: vi.fn() }));

import { auth, clerkClient } from "@clerk/nextjs/server";
import { getFunctionName, type FunctionReference } from "convex/server";
import { fetchMutation } from "convex/nextjs";
import { ConvexError } from "convex/values";
import { api } from "@convex/_generated/api";
import { getConvexToken } from "@/lib/convex/server";
import { verifyServerProof } from "@/lib/server-proof";
import { POST } from "./route";

const SERVER_SECRET = "test-convex-server-secret-account-delete";
const deleteUser = vi.fn();

afterEach(() => {
  vi.unstubAllEnvs();
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONVEX_SERVER_SECRET", SERVER_SECRET);
  deleteUser.mockReset().mockResolvedValue(undefined);
  vi.mocked(auth).mockResolvedValue({ userId: "user_1" } as Awaited<ReturnType<typeof auth>>);
  vi.mocked(clerkClient).mockResolvedValue({ users: { deleteUser } } as unknown as Awaited<ReturnType<typeof clerkClient>>);
  vi.mocked(getConvexToken).mockResolvedValue("tok");
  vi.mocked(fetchMutation).mockReset().mockResolvedValue({ deleted: true, status: "pending" });
});

describe("POST /api/account/delete", () => {
  it("returns 401 when there is no userId", async () => {
    vi.mocked(auth).mockResolvedValue({ userId: null } as Awaited<ReturnType<typeof auth>>);

    const res = await POST();

    expect(res.status).toBe(401);
    expect(fetchMutation).not.toHaveBeenCalled();
    expect(deleteUser).not.toHaveBeenCalled();
    expect(clerkClient).not.toHaveBeenCalled();
  });

  it("returns 401 when the Convex token is missing", async () => {
    vi.mocked(getConvexToken).mockResolvedValue(null);
    expect((await POST()).status).toBe(401);
    expect(fetchMutation).not.toHaveBeenCalled();
    expect(clerkClient).not.toHaveBeenCalled();
  });

  it("fails closed with 500 before purging if CONVEX_SERVER_SECRET is missing", async () => {
    vi.stubEnv("CONVEX_SERVER_SECRET", "");
    const res = await POST();
    expect(res.status).toBe(500);
    expect(fetchMutation).not.toHaveBeenCalled();
    expect(clerkClient).not.toHaveBeenCalled();
  });

  it("records pending deletion and purges data, deletes Clerk user, then marks deletion completed", async () => {
    const res = await POST();

    expect(fetchMutation).toHaveBeenNthCalledWith(1, api.users.deleteAccount, {}, { token: "tok" });
    expect(deleteUser).toHaveBeenCalledWith("user_1");
    expect(vi.mocked(fetchMutation).mock.invocationCallOrder[0]).toBeLessThan(deleteUser.mock.invocationCallOrder[0]);

    const [completeFn, completeArgs, completeOpts] = vi.mocked(fetchMutation).mock.calls[1] as [
      FunctionReference<"mutation">,
      { serverProof: string },
      { token: string },
    ];
    expect(getFunctionName(completeFn)).toBe(getFunctionName(api.users.completeAccountDeletion));
    expect(completeOpts).toEqual({ token: "tok" });
    expect(
      await verifyServerProof("account:complete-deletion", "user_1", "user_1", completeArgs.serverProof, SERVER_SECRET),
    ).toBe(true);
    expect(deleteUser.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(fetchMutation).mock.invocationCallOrder[1]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
  });

  it.each([new ConvexError("Unauthenticated"), new Error("transient")])(
    "stops before Clerk deletion for purge failures: %s", async (error) => {
      vi.mocked(fetchMutation).mockRejectedValue(error);
      expect((await POST()).status).toBe(500);
      expect(clerkClient).not.toHaveBeenCalled();
    },
  );

  it("keeps deletion pending while Clerk is deferred/failing and completes cleanly on retry", async () => {
    let rejectClerk!: (error: Error) => void;
    deleteUser.mockImplementationOnce(
      () => new Promise<void>((_, reject) => {
        rejectClerk = reject;
      }),
    );

    const firstAttempt = POST();
    await vi.waitFor(() => expect(deleteUser).toHaveBeenCalledTimes(1));

    // While Clerk is deferred, deleteAccount already recorded pending deletion,
    // and completeAccountDeletion has NOT been called yet.
    expect(fetchMutation).toHaveBeenCalledTimes(1);
    expect(fetchMutation).toHaveBeenCalledWith(api.users.deleteAccount, {}, { token: "tok" });

    // Simulate Clerk outage.
    rejectClerk(new Error("Clerk unavailable"));
    const firstRes = await firstAttempt;
    expect(firstRes.status).toBe(500);
    expect(await firstRes.json()).toEqual({
      error: "Your data was removed but the sign-in account could not be deleted. Sign in again and retry.",
    });
    expect(fetchMutation).toHaveBeenCalledTimes(1);

    // Retry succeeds idempotently and marks deletion completed.
    deleteUser.mockResolvedValueOnce(undefined);
    const retryRes = await POST();
    expect(retryRes.status).toBe(200);
    expect(await retryRes.json()).toEqual({ success: true });
    expect(fetchMutation).toHaveBeenNthCalledWith(2, api.users.deleteAccount, {}, { token: "tok" });
    expect(fetchMutation).toHaveBeenNthCalledWith(
      3,
      api.users.completeAccountDeletion,
      { serverProof: expect.any(String) },
      { token: "tok" },
    );
  });

  it("treats Clerk 404 on retry as already deleted and marks deletion completed", async () => {
    deleteUser.mockRejectedValueOnce(Object.assign(new Error("Not Found"), { status: 404 }));

    const res = await POST();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(fetchMutation).toHaveBeenNthCalledWith(
      2,
      api.users.completeAccountDeletion,
      { serverProof: expect.any(String) },
      { token: "tok" },
    );
  });
});
