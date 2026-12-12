/* NEXORA AI — Service Worker
   Offline app shell: precaches the page, manifest and icons on install,
   serves navigations network-first with a cached fallback, and caches
   static assets at runtime. API calls are never cached. */
"use strict";

var CACHE = "nexora-pwa-v6";
/* This worker lives at the site root: the page is "index.html", the manifest
   is "manifest.webmanifest", and the icons stay under "assets/". */
var ASSET = "assets/";
var PAGE = "index.html";
var OFFLINE = "offline.html";
var SHELL = [
  PAGE,
  OFFLINE,
  "manifest.webmanifest",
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
  if (req.method !== "GET") return; // never intercept posts

  var url;
  try { url = new URL(req.url); } catch (e) { return; }

  // API traffic is never cached: same-origin /api/ endpoints and all
  // cross-origin requests (Supabase, Gemini) go straight to the network.
  if (url.origin !== self.location.origin || url.pathname.indexOf("/api/") === 0) {
    return;
  }

  // Large media streams straight from the network: caching range responses
  // is unreliable and would waste device storage.
  if (/\.mp4$/i.test(url.pathname)) return;

  // Page navigations: network first; offline, serve the cached page if
  // we have it, then the cached app shell, then the offline notice.
  // Only the root/index response may refresh the cached shell, so a
  // static page (e.g. services.html) never overwrites it.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).then(function (res) {
        if (res && res.status === 200) {
          var copy = res.clone();
          var isShell = url.pathname === "/" || url.pathname === "/" + PAGE;
          caches.open(CACHE).then(function (cache) {
            cache.put(isShell ? PAGE : req, copy);
          });
        }
        return res;
      }).catch(function () {
        return caches.match(req, { ignoreSearch: true }).then(function (hit) {
          return hit || caches.match(PAGE, { ignoreSearch: true });
        }).then(function (hit) {
          return hit || caches.match(OFFLINE, { ignoreSearch: true });
        });
      })
    );
    return;
  }

  // Static assets: stale-while-revalidate.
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
