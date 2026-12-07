/* NEXORA AI — Service Worker
   Offline app shell: precaches the page, manifest and icons on install,
   serves navigations network-first with a cached fallback, and caches
   fonts / static assets at runtime. API calls are never cached. */
"use strict";

var CACHE = "nexora-pwa-v1";
/* Paths resolve against this worker's own location, so the same file works
   from assets/ (this hosted page) or copied to a site root. */
var ASSET = "./";
var PAGE = "./index.html";
var SHELL = [
  PAGE,
  ASSET + "manifest.webmanifest",
  ASSET + "icon-192.png",
  ASSET + "icon-512.png",
  ASSET + "icon-maskable-512.png",
  ASSET + "apple-touch-icon.png"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(SHELL);
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === CACHE ? null : caches.delete(k);
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return; // never intercept posts (e.g. the Gemini endpoint)

  var url;
  try { url = new URL(req.url); } catch (e) { return; }

  // Page navigations: network first, fall back to the cached app shell offline.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(CACHE).then(function (cache) { cache.put(PAGE, copy); });
        return res;
      }).catch(function () {
        return caches.match(PAGE, { ignoreSearch: true }).then(function (hit) {
          return hit || caches.match(req, { ignoreSearch: true });
        });
      })
    );
    return;
  }

  // Cross-origin API traffic: leave it to the network, uncached.
  if (url.origin !== self.location.origin &&
      url.hostname !== "fonts.googleapis.com" &&
      url.hostname !== "fonts.gstatic.com") {
    return;
  }

  // Static assets & fonts: stale-while-revalidate.
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (hit) {
      var network = fetch(req).then(function (res) {
        if (res && (res.status === 200 || res.type === "opaque")) {
          var copy = res.clone();
          caches.open(CACHE).then(function (cache) { cache.put(req, copy); });
        }
        return res;
      }).catch(function () { return hit; });
      return hit || network;
    })
  );
});

self.addEventListener("message", function (event) {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});
