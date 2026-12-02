const CACHE_NAME = "optical-fit-shell-v3";
const APP_SHELL = [
  "./", "./index.html", "./manifest.json",
  "./assets/css/app.css", "./assets/js/app.js", "./assets/js/database.js",
  "./assets/js/i18n.js", "./assets/icons/icon.svg",
  "./assets/fonts/dm-sans-latin.woff2", "./assets/fonts/cairo-arabic.woff2", "./assets/fonts/cairo-latin.woff2"
];
self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))));
  self.clients.claim();
});
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request).then(response => {
    if (response.ok && new URL(event.request.url).origin === self.location.origin) {
      const copy = response.clone(); caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
    }
    return response;
  }).catch(() => caches.match("./index.html"))));
});
