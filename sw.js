/* Service Worker：讓 App 打開不必等網路、沒網路也打得開
   路徑一律相對（本機在 /、雲端在 GitHub Pages 的 /memorhyth-web/ 底下都能動）

   BUILD 由發佈腳本（publish-web）置換成當次版本戳記：
   檔案內容因此每次都不同 → 瀏覽器一定會安裝新的 SW → 舊快取被清掉，
   資產網址也帶 ?v=<build> → HTTP 快取不可能餵回舊版程式。

   首頁先問網路（才拿得到新版），等超過 1.5 秒就先用手機裡存的那一份；
   帶版本號的檔案內容不會變，直接從快取拿。API 一律走網路，這裡不碰。 */
const BUILD = '20261228T090942'; // 發佈時置換
const DEV = BUILD === 'dev';
const CACHE = `memorhyth-shell-${BUILD}`;
const FONTS = 'memorhyth-fonts'; // 跨版本共用：字型檔的網址不同就是不同內容
const V = DEV ? '' : `?v=${BUILD}`;
const SHELL = [
  './',
  `./style.css${V}`,
  `./parser.js${V}`,
  `./app.js${V}`,
  `./vendor/jsQR.js${V}`,
  `./qr.js${V}`,
  `./art/empty.svg${V}`,
  './manifest.webmanifest',
  './icon.svg',
  './icon-180.png',
  './icon-192.png',
];
const HTML_PATIENCE = 1500;

self.addEventListener('install', (e) => {
  // cache:'reload' → 繞過 HTTP 快取，整套都是同一次發佈的
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== FONTS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/* 手機推播：伺服器送來的加密內容在這裡變成系統通知。
   iOS 只有「加入主畫面」的 App 才收得到（Apple 的限制）。 */
self.addEventListener('push', (e) => {
  let data = { title: 'MemoRhyth', body: '有新的提醒' };
  try {
    if (e.data) data = { ...data, ...e.data.json() };
  } catch {
    if (e.data) data.body = e.data.text();
  }
  e.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: './icon-192.png',
      tag: data.tag || 'memorhyth',
      renotify: true,
      data: { url: data.url || './' },
    }),
  );
});

/* 點通知 → 直接開 App（已開著就切過去，不再開新視窗） */
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = e.notification.data?.url || './';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if (client.url.includes(self.registration.scope) && 'focus' in client) return client.focus();
      }
      return self.clients.openWindow(target);
    }),
  );
});

/** 首頁：網路優先，太慢或沒網路就用裝好的那一份（一律存在 './'，網址裡的金鑰不進快取） */
async function openApp(request) {
  const saved = await caches.match('./', { cacheName: CACHE });
  if (!saved) return fetch(request);
  // no-cache：GitHub Pages 允許首頁在瀏覽器快取放 10 分鐘，這裡每次都要核對有沒有新版（沒變只回 304）
  const online = fetch(request.url, { cache: 'no-cache' }).then((res) => (res.ok ? res : saved));
  online.catch(() => {});
  const waited = new Promise((ok) => setTimeout(() => ok(saved), HTML_PATIENCE));
  return Promise.race([online.catch(() => saved), waited]);
}

/** 內容跟著網址走的檔案：有存就直接用，沒存才抓 */
async function cacheFirst(request, cacheName, limit = 0) {
  const cache = await caches.open(cacheName);
  const saved = await cache.match(request);
  if (saved) return saved;
  const res = await fetch(request);
  if (res.ok) {
    await cache.put(request, res.clone());
    if (limit) {
      const keys = await cache.keys();
      await Promise.all(keys.slice(0, Math.max(0, keys.length - limit)).map((k) => cache.delete(k)));
    }
  }
  return res;
}

/** 開發中：檔案隨時在改，一律先問伺服器 */
async function networkFirst(request) {
  try {
    return await fetch(request);
  } catch (err) {
    const saved = await caches.match(request.mode === 'navigate' ? './' : request, { ignoreSearch: true });
    if (saved) return saved;
    throw err;
  }
}

self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.pathname.includes('/api/')) return;
  if (/^fonts\.(?:googleapis|gstatic)\.com$/.test(url.hostname)) return e.respondWith(cacheFirst(request, FONTS, 80));
  if (url.origin !== self.location.origin) return;
  if (DEV) return e.respondWith(networkFirst(request));
  if (request.mode === 'navigate') return e.respondWith(openApp(request));
  e.respondWith(cacheFirst(request, CACHE));
});
