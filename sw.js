/* ============================================================
   Service Worker - 实现手机与电脑断网离线刷题（PWA 缓存）
   ============================================================ */
const CACHE_NAME = "marxism-quiz-cache-v4";
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./subjective.html",
  "./subjective.css",
  "./subjective.js",
  "./data/subjective.js",
  "./manifest.webmanifest",
  "./icons/icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./data/ch0.js",
  "./data/ch1_1.js",
  "./data/ch1_2.js",
  "./data/ch2.js",
  "./data/ch3_1.js",
  "./data/ch3_2.js",
  "./data/ch4.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  // GitHub API 与跨域请求始终走网络，不拦截缓存
  if (url.origin !== self.location.origin) return;

  // Stale-While-Revalidate：优先秒开本地缓存，有网时后台静默更新
  event.respondWith(
    caches.match(req).then((cached) => {
      const fetchPromise = fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
          }
          return res;
        })
        .catch(() => cached);

      return cached || fetchPromise;
    })
  );
});
