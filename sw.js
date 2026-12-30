/* ============================================================
   Service Worker v5
   - 核心页面/脚本采用 Network-First：有网刷新立刻拿新版，断网秒切离线缓存
   - 图标等静态资源采用 Cache-First
   ============================================================ */
const CACHE_NAME = "marxism-quiz-cache-v6";
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./subjective.html",
  "./subjective.css",
  "./subjective.js",
  "./data/subjective.js",
  "./notes.html",
  "./notes.css",
  "./notes.js",
  "./data/notes.js",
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
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  // 跨域请求（如 api.github.com）始终直连网络，不缓存
  if (url.origin !== self.location.origin) return;

  // 图片图标优先缓存
  if (url.pathname.endsWith(".png") || url.pathname.endsWith(".svg")) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req).then((res) => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone));
        }
        return res;
      }))
    );
    return;
  }

  // HTML / CSS / JS 采用 Network-First：联网立刻拿到最新版，断网自动回退缓存
  event.respondWith(
    fetch(req, { cache: "no-cache" })
      .then((res) => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
