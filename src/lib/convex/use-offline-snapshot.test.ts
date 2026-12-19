import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useOfflineSnapshot } from "./use-offline-snapshot";

interface MockConnectionState {
  isWebSocketConnected: boolean;
  hasEverConnected: boolean;
  connectionRetries: number;
}

const mocks = vi.hoisted(() => ({
  userId: "alice" as string | null,
  state: {
    isWebSocketConnected: true,
    hasEverConnected: true,
    connectionRetries: 0,
  } as MockConnectionState,
  listeners: new Set<(state: MockConnectionState) => void>(),
}));

function emitConnectionState(next: Partial<MockConnectionState>) {
  mocks.state = { ...mocks.state, ...next };
  for (const listener of mocks.listeners) listener(mocks.state);
}

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ userId: mocks.userId }),
}));
vi.mock("convex/react", () => {
  const client = {
    connectionState: () => mocks.state,
    subscribeToConnectionState: (cb: (state: MockConnectionState) => void) => {
      mocks.listeners.add(cb);
      return () => {
        mocks.listeners.delete(cb);
      };
    },
  };
  return { useConvex: () => client };
});

const aliceKey = "cooksnap:snapshot:alice:recipes";
const bobKey = "cooksnap:snapshot:bob:recipes";

beforeEach(() => {
  mocks.userId = "alice";
  mocks.state = {
    isWebSocketConnected: true,
    hasEverConnected: true,
    connectionRetries: 0,
  };
  mocks.listeners.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

it("shows the last live data as a read-only fallback immediately when connection state changes", () => {
  localStorage.setItem(aliceKey, JSON.stringify(["older recipe"]));
  const { result, rerender } = renderHook(
    ({ live }: { live?: string[] }) => useOfflineSnapshot("recipes", live),
    { initialProps: {} },
  );
  expect(result.current).toEqual({ data: undefined, offline: false, disconnected: false });

  const live = ["latest recipe"];
  rerender({ live });
  expect(localStorage.getItem(aliceKey)).toBe(JSON.stringify(live));

  act(() => emitConnectionState({ isWebSocketConnected: false, hasEverConnected: true }));
  expect(result.current).toEqual({ data: live, offline: false, disconnected: true });

  rerender({});
  expect(result.current).toEqual({ data: live, offline: true, disconnected: true });
  expect(localStorage.getItem(aliceKey)).toBe(JSON.stringify(live));

  act(() => emitConnectionState({ isWebSocketConnected: true, hasEverConnected: true }));
  expect(result.current).toEqual({ data: undefined, offline: false, disconnected: false });
});

it("does not flash offline during an online cold-start handshake, but falls back immediately when offline or retrying", () => {
  localStorage.setItem(aliceKey, JSON.stringify(["saved recipe"]));
  mocks.state = {
    isWebSocketConnected: false,
    hasEverConnected: false,
    connectionRetries: 0,
  };
  const onLineSpy = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);

  const { result } = renderHook(() => useOfflineSnapshot<string[]>("recipes", undefined));
  expect(result.current).toEqual({ data: undefined, offline: false, disconnected: false });

  // First failed connection retry surfaces the offline snapshot immediately.
  act(() => emitConnectionState({ connectionRetries: 1 }));
  expect(result.current).toEqual({ data: ["saved recipe"], offline: true, disconnected: true });

  // Browser offline event also triggers fallback immediately even with zero retries.
  act(() => emitConnectionState({ connectionRetries: 0 }));
  expect(result.current.disconnected).toBe(false);
  onLineSpy.mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event("offline"));
  });
  expect(result.current).toEqual({ data: ["saved recipe"], offline: true, disconnected: true });
});

it("reads and writes snapshots for the active user and exposes no snapshot on sign-out", () => {
  localStorage.setItem(aliceKey, JSON.stringify(["Alice's recipe"]));
  localStorage.setItem(bobKey, JSON.stringify(["Bob's recipe"]));
  mocks.state = {
    isWebSocketConnected: false,
    hasEverConnected: true,
    connectionRetries: 0,
  };
  const { result, rerender } = renderHook(
    ({ live }: { live?: string[] }) => useOfflineSnapshot("recipes", live),
    { initialProps: {} },
  );
  expect(result.current.data).toEqual(["Alice's recipe"]);

  mocks.userId = "bob";
  rerender({});
  expect(result.current.data).toEqual(["Bob's recipe"]);
  rerender({ live: ["Bob's new recipe"] });
  expect(localStorage.getItem(bobKey)).toBe(JSON.stringify(["Bob's new recipe"]));
  expect(localStorage.getItem(aliceKey)).toBe(JSON.stringify(["Alice's recipe"]));

  mocks.userId = null;
  rerender({});
  expect(result.current.data).toBeUndefined();
  rerender({ live: ["Signed-out data"] });
  expect(localStorage.length).toBe(2);
  expect(localStorage.getItem(aliceKey)).toBe(JSON.stringify(["Alice's recipe"]));
  expect(localStorage.getItem(bobKey)).toBe(JSON.stringify(["Bob's new recipe"]));
});
