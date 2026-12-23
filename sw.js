/* MapViet: lưu ứng dụng và phần bản đồ đã xem để mở được khi mất mạng */
const APP = 'mv-app-v1';
const TILES = 'mv-tiles';      /* tên này phải giữ nguyên: nút "Xoá bộ nhớ bản đồ" trong app dùng nó */
const CFG = 'mv-cfg';
const MAPLIB = 'https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist/maplibre-gl.js';
const TILE_HOSTS = ['tiles.openfreemap.org'];
const MAX_TILES = 4000;
const SHELL = new URL('./index.html', self.location).href;

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(APP);
    /* thiếu tệp nào thì bỏ qua tệp đó, không làm hỏng cả việc cài đặt */
    await Promise.all([SHELL, './voice-data.js', './maplibre.js', MAPLIB].map(u => c.add(u).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(n => n.startsWith('mv-app-') && n !== APP).map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});

let tilesOn = null;
async function tilesEnabled() {
  if (tilesOn === null) tilesOn = !(await (await caches.open(CFG)).match('./tiles-off'));
  return tilesOn;
}

self.addEventListener('message', e => {
  const m = e.data || {};
  e.waitUntil((async () => {
    if (m.cmd === 'cfg') {
      tilesOn = m.tiles !== false;
      const c = await caches.open(CFG);
      if (tilesOn) await c.delete('./tiles-off'); else await c.put('./tiles-off', new Response('1'));
    } else if (m.cmd === 'clear') {
      await caches.delete(TILES);
    }
  })());
});

/* Lấy từ mạng trước, quá thời gian hoặc mất mạng thì dùng bản đã lưu */
async function networkFirst(e, cacheName, key, ms) {
  const c = await caches.open(cacheName);
  const net = fetch(e.request, { cache: 'no-cache' }).then(async r => {
    if (r.ok) await c.put(key, r.clone());
    return r;
  });
  e.waitUntil(net.catch(() => {}));
  const slow = new Promise(ok => setTimeout(ok, ms));
  try {
    const r = await Promise.race([net, slow]);
    if (r && r.ok) return r;
    return (await c.match(key)) || r || (await net);
  } catch (err) {
    const old = await c.match(key);
    if (old) return old;
    throw err;
  }
}

async function cacheFirst(e, cacheName, trim) {
  const c = await caches.open(cacheName);
  const old = await c.match(e.request);
  if (old) return old;
  const r = await fetch(e.request);
  if (r.ok) {
    const copy = r.clone();
    e.waitUntil(c.put(e.request, copy).then(() => (trim ? trimTiles(c) : null)).catch(() => {}));
  }
  return r;
}

let puts = 0;
async function trimTiles(c) {
  if (++puts % 200) return;
  const keys = await c.keys();
  if (keys.length > MAX_TILES) await Promise.all(keys.slice(0, keys.length - MAX_TILES).map(k => c.delete(k)));
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    /* kiểm tra phiên bản (version.json và ?_=...) luôn hỏi máy chủ */
    if (url.pathname.endsWith('/version.json') || url.searchParams.has('_')) return;
    const base = new URL('./', self.location).pathname;
    if (req.mode === 'navigate' && (url.pathname === base || url.pathname === base + 'index.html')) {
      e.respondWith(networkFirst(e, APP, SHELL, 4000));
    } else if (/\/(voice-data|maplibre)\.js$/.test(url.pathname)) {
      e.respondWith(networkFirst(e, APP, url.origin + url.pathname, 3000));
    }
    return;
  }

  if (req.url === MAPLIB) {
    e.respondWith(cacheFirst(e, APP, false));
    return;
  }

  if (TILE_HOSTS.includes(url.host)) {
    e.respondWith((async () => {
      if (!(await tilesEnabled())) return fetch(req);
      /* kiểu bản đồ và danh mục ô bản đồ có thể đổi: lấy mạng trước */
      if (url.pathname.startsWith('/styles/') || url.pathname === '/planet') return networkFirst(e, TILES, req.url, 4000);
      return cacheFirst(e, TILES, true);
    })());
  }
  /* tìm đường, tìm địa điểm, dữ liệu camera: không lưu, đi thẳng ra mạng */
});
