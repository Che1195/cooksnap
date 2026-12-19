/**
 * CookSnap service worker — hand-rolled (no build-tool coupling; Next 16's
 * Turbopack has no stable SW plugin story). Strategy:
 *
 *   /_next/static, /icons, manifest  → cache-first (hashed/immutable assets)
 *   /_next/image                     → stale-while-revalidate
 *   navigations (HTML)               → network-first, same-URL cached fallback
 *   /api, /auth, /__clerk, /login,
 *   /signup, cross-origin            → untouched (never cached)
 *
 * Data offline is handled in the app layer: per-user read-only snapshots of
 * recipes and shopping lists are persisted in localStorage, and edits stay
 * disabled while offline or disconnected. Page and image caches are cleared
 * on sign-out and account deletion via CLEAR_USER_CACHES.
 */

const CACHE_VERSION = "v2";
const STATIC_CACHE = `cooksnap-static-${CACHE_VERSION}`;
const PAGE_CACHE = `cooksnap-pages-${CACHE_VERSION}`;
const IMAGE_CACHE = `cooksnap-images-${CACHE_VERSION}`;
const ACTIVE_CACHES = [STATIC_CACHE, PAGE_CACHE, IMAGE_CACHE];

const AUTH_PATHS = ["/login", "/signup", "/auth/", "/__clerk/"];

function isAuthPath(pathname) {
  return AUTH_PATHS.some((prefix) =>
    prefix.endsWith("/")
      ? pathname.startsWith(prefix)
      : pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => !ACTIVE_CACHES.includes(name))
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "CLEAR_USER_CACHES") {
    event.waitUntil(
      Promise.all([caches.delete(PAGE_CACHE), caches.delete(IMAGE_CACHE)]),
    );
  }
});

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.status === 200 && !response.redirected) {
    cache.put(request, response.clone());
  }
  return response;
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const refresh = fetch(request)
    .then((response) => {
      if (response.ok && response.status === 200 && !response.redirected) {
        cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => undefined);
  return cached || (await refresh) || Response.error();
}

function isCacheableNavigationResponse(request, response) {
  if (!response.ok || response.status !== 200 || response.redirected) {
    return false;
  }
  if (response.type && response.type !== "basic" && response.type !== "default") {
    return false;
  }
  const reqUrl = new URL(request.url);
  if (isAuthPath(reqUrl.pathname)) return false;
  if (response.url) {
    try {
      const resUrl = new URL(response.url);
      if (resUrl.origin !== reqUrl.origin || resUrl.pathname !== reqUrl.pathname) {
        return false;
      }
      if (isAuthPath(resUrl.pathname)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (isCacheableNavigationResponse(request, response)) {
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    return new Response(
      "<!doctype html><title>Offline</title><h1>Offline</h1><p>CookSnap needs a connection for this page.</p>",
      { status: 503, headers: { "Content-Type": "text/html" } },
    );
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (isAuthPath(url.pathname)) return;

  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/manifest.webmanifest"
  ) {
    event.respondWith(cacheFirst(request, STATIC_CACHE));
    return;
  }

  if (url.pathname.startsWith("/_next/image")) {
    event.respondWith(staleWhileRevalidate(request, IMAGE_CACHE));
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, PAGE_CACHE));
  }
});
