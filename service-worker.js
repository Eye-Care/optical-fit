/* Optical Fit service worker.
 * Versioned shell cache + runtime cache. Navigation is network-first with a cached
 * shell / offline fallback; static assets are stale-while-revalidate. A new worker
 * never activates on its own - the page asks the user and posts SKIP_WAITING. */

const VERSION = "v8";
const CACHE_PREFIX = "optical-fit-";
const SHELL_CACHE = `${CACHE_PREFIX}shell-${VERSION}`;
const RUNTIME_CACHE = `${CACHE_PREFIX}runtime-${VERSION}`;
const OFFLINE_URL = "./offline.html";
const NAVIGATION_TIMEOUT = 4500;

const SHELL_ASSETS = [
  "./",
  "./index.html",
  OFFLINE_URL,
  "./manifest.json",
  "./assets/css/app.css",
  "./assets/js/app.js",
  "./assets/js/customers.js",
  "./assets/js/database.js",
  "./assets/js/i18n.js",
  "./assets/js/validators.js",
  "./assets/js/prescription-rules.js",
  "./assets/js/prescriptions.js",
  "./assets/icons/icon.svg",
  "./assets/icons/icon-maskable.svg",
  "./assets/fonts/dm-sans-latin.woff2",
  "./assets/fonts/cairo-arabic.woff2",
  "./assets/fonts/cairo-latin.woff2"
];

const MINIMAL_OFFLINE_PAGE = "<!doctype html><meta charset=\"utf-8\"><title>Optical Fit</title>" +
  "<body style=\"font-family:system-ui,sans-serif;padding:40px;line-height:1.6\">" +
  "<h1 style=\"font-size:20px\">Optical Fit is offline</h1>" +
  "<p>The cached application files are not available on this device. Reconnect and reload the page.</p>";

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const stored = await Promise.all(SHELL_ASSETS.map(async asset => {
      try {
        const response = await fetch(new Request(asset, { cache: "reload" }));
        if (!response || !response.ok) throw new Error(`${asset} responded ${response ? response.status : "without a response"}`);
        await cache.put(asset, response);
        return true;
      } catch (error) {
        console.warn(`[Optical Fit] Pre-cache failed for ${asset}:`, error);
        return false;
      }
    }));
    if (stored.includes(false)) {
      /* Never keep a half-filled shell: drop it so the previous working version stays in charge. */
      await caches.delete(SHELL_CACHE);
      throw new Error("Application shell could not be cached completely.");
    }
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith(CACHE_PREFIX) && key !== SHELL_CACHE && key !== RUNTIME_CACHE)
      .map(key => caches.delete(key).catch(() => false)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", event => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try { url = new URL(request.url); } catch (error) { return; }
  if (url.origin !== self.location.origin) return;
  if (url.protocol !== "http:" && url.protocol !== "https:") return;

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request));
    return;
  }
  if (request.destination === "document") return;
  event.respondWith(serveStatic(request));
});

async function handleNavigation(request) {
  try {
    const response = await fetchWithTimeout(request, NAVIGATION_TIMEOUT);
    if (!response) throw new Error("No response");
    if (response.type === "opaqueredirect" || response.status >= 500) throw new Error(`Navigation responded ${response.status}`);
    return response;
  } catch (error) {
    return navigationFallback(request);
  }
}

function fetchWithTimeout(request, timeout) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Network timed out")), timeout);
    fetch(request).then(response => { clearTimeout(timer); resolve(response); },
      error => { clearTimeout(timer); reject(error); });
  });
}

async function navigationFallback(request) {
  const scopePath = new URL(self.registration.scope).pathname.replace(/\/+$/, "");
  const requestedPath = new URL(request.url).pathname.replace(/\/+$/, "");
  const isAppEntry = requestedPath === scopePath || requestedPath === `${scopePath}/index.html`;

  if (isAppEntry) {
    const shell = (await caches.match("./index.html")) || (await caches.match("./"));
    if (shell) return shell;
  }

  /* Unknown addresses get the offline page, never an unrelated cached document. */
  const offlinePage = await caches.match(OFFLINE_URL);
  if (offlinePage) return offlinePage;

  return new Response(MINIMAL_OFFLINE_PAGE, {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8" }
  });
}

async function serveStatic(request) {
  const cached = await caches.match(request);
  const network = fetch(request).then(async response => {
    if (response && response.ok && response.type === "basic" && !cached) {
      try {
        const cache = await caches.open(RUNTIME_CACHE);
        await cache.put(request, response.clone());
      } catch (error) {
        console.warn("[Optical Fit] Runtime cache write failed:", error);
      }
    }
    return response;
  });

  if (cached) {
    network.catch(() => {});
    return cached;
  }
  try {
    return await network;
  } catch (error) {
    return new Response("", { status: 504, statusText: "Offline" });
  }
}
