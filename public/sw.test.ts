// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

interface FakeCache {
  store: Map<string, Response>;
  match: (req: Request | string) => Promise<Response | undefined>;
  put: (req: Request | string, res: Response) => Promise<void>;
}

function createSwHarness() {
  const listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  const cacheMap = new Map<string, FakeCache>();

  function getOrCreateCache(name: string): FakeCache {
    let cache = cacheMap.get(name);
    if (!cache) {
      const store = new Map<string, Response>();
      cache = {
        store,
        match: async (req) => {
          const key = typeof req === "string" ? req : new URL(req.url).pathname;
          return store.get(key);
        },
        put: async (req, res) => {
          const key = typeof req === "string" ? req : new URL(req.url).pathname;
          store.set(key, res);
        },
      };
      cacheMap.set(name, cache);
    }
    return cache;
  }

  const caches = {
    open: async (name: string) => getOrCreateCache(name),
    keys: async () => [...cacheMap.keys()],
    delete: async (name: string) => cacheMap.delete(name),
  };

  const fetchMock = vi.fn();
  const selfObj: Record<string, unknown> = {
    location: { origin: "https://cooksnap.app" },
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn().mockResolvedValue(undefined) },
    addEventListener: (type: string, cb: (event: Record<string, unknown>) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(cb);
      listeners.set(type, list);
    },
  };

  const source = readFileSync(resolve(process.cwd(), "public/sw.js"), "utf8");
  const context = vm.createContext({
    self: selfObj,
    caches,
    fetch: fetchMock,
    URL,
    Response,
    Promise,
  });
  vm.runInContext(source, context);

  async function dispatch(type: string, event: Record<string, unknown>) {
    const promises: Promise<unknown>[] = [];
    let responsePromise: Promise<Response> | undefined;
    const wrapped = {
      ...event,
      waitUntil: (p: Promise<unknown>) => promises.push(p),
      respondWith: (p: Promise<Response>) => {
        responsePromise = p;
      },
    };
    for (const cb of listeners.get(type) ?? []) cb(wrapped);
    await Promise.all(promises);
    return responsePromise ? await responsePromise : undefined;
  }

  return { cacheMap, caches, fetchMock, dispatch };
}

describe("public/sw.js", () => {
  it("purges outdated v1 caches on activate and clears user page/image caches on CLEAR_USER_CACHES", async () => {
    const sw = createSwHarness();
    await sw.caches.open("cooksnap-pages-v1");
    await sw.caches.open("cooksnap-static-v2");
    await sw.caches.open("cooksnap-pages-v2");
    await sw.caches.open("cooksnap-images-v2");

    await sw.dispatch("activate", {});
    expect(sw.cacheMap.has("cooksnap-pages-v1")).toBe(false);
    expect(sw.cacheMap.has("cooksnap-static-v2")).toBe(true);

    await sw.dispatch("message", { data: { type: "CLEAR_USER_CACHES" } });
    expect(sw.cacheMap.has("cooksnap-static-v2")).toBe(true);
    expect(sw.cacheMap.has("cooksnap-pages-v2")).toBe(false);
    expect(sw.cacheMap.has("cooksnap-images-v2")).toBe(false);
  });

  it("never caches redirected auth responses, /login, /signup, or /__clerk/", async () => {
    const sw = createSwHarness();
    const redirectedResponse = new Response("<html>login</html>", { status: 200 });
    Object.defineProperty(redirectedResponse, "redirected", { value: true });
    Object.defineProperty(redirectedResponse, "url", { value: "https://cooksnap.app/login" });
    sw.fetchMock.mockResolvedValueOnce(redirectedResponse);

    await sw.dispatch("fetch", {
      request: {
        method: "GET",
        mode: "navigate",
        url: "https://cooksnap.app/shopping-list",
      },
    });
    const pageCache = sw.cacheMap.get("cooksnap-pages-v2");
    expect(pageCache?.store.size ?? 0).toBe(0);

    // Auth routes are bypassed entirely (no respondWith).
    for (const path of ["/login", "/signup", "/__clerk/session"]) {
      const handled = await sw.dispatch("fetch", {
        request: { method: "GET", mode: "navigate", url: `https://cooksnap.app${path}` },
      });
      expect(handled).toBeUndefined();
    }
  });

  it("returns 503 offline HTML on cache miss instead of serving /shopping-list under another URL", async () => {
    const sw = createSwHarness();
    const pageCache = await sw.caches.open("cooksnap-pages-v2");
    await pageCache.put("/shopping-list", new Response("<html>shopping</html>", { status: 200 }));
    sw.fetchMock.mockRejectedValueOnce(new Error("offline"));

    const res = await sw.dispatch("fetch", {
      request: {
        method: "GET",
        mode: "navigate",
        url: "https://cooksnap.app/meal-plan",
      },
    });
    expect(res?.status).toBe(503);
    expect(await res?.text()).toContain("Offline");
  });
});
