/**
 * WeMusic Service Worker
 * 策略：
 *   - HTML / 入口 JS / CSS / 图标：Network First，版本号更新时自动失效
 *   - 构建产物 chunks（hash 命名，内容不可变）：Cache First
 *   - API 请求（/api/）：Network Only，不缓存
 *   - 音乐封面图（QQ 音乐 CDN）：Stale While Revalidate
 *
 * 预缓存：install 时读取 /dist/sw-precache.json（由 vite.config.js 的
 * sw-precache-manifest 插件在构建时生成），全量缓存所有 JS 产物
 * （含业务 chunks）。修复历史 bug：v8 只预缓存 app.js/login.js，网络
 * 抖动时未缓存的 chunks 返回 503，ES module 链断裂导致整页死页。
 */

const CACHE_VERSION = 'wemusic-v18';
// 页面引用带 ?v=<构建戳> 的静态资源（绕过 CF 的 4 小时浏览器缓存），
// 而预缓存按无参数 URL 存储；match 时忽略查询串才能命中已有缓存。
const IGNORE_SEARCH = { ignoreSearch: true };
// 预缓存 fetch 超时：半死网络下 fetch 会永久挂起（不 resolve 不 reject），
// 导致 install 的 allSettled 永不完成、SW 永远卡在 installing、死页焊死。
const PRECACHE_FETCH_TIMEOUT_MS = 10000;
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const IMG_CACHE    = `${CACHE_VERSION}-img`;
// API 读数据缓存：按账号分桶（bucket 名含 Authorization hash，不同登录态不串数据）
const DATA_CACHE_PREFIX = `${CACHE_VERSION}-data`;

// 可缓存的读接口白名单（GET 幂等读数据）：网络失败时回退上次成功的响应，
// 解决弱网/CF 链路抖动时「页面正常但数据全空」的问题。
const API_CACHEABLE_RE = /^\/api\/(playlists\b|stats\/|auth\/(session|me|preferences|custom-palettes)\b)/;

const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/login.html',
  '/css/style.css',
  '/css/admin.css',
  '/dist/app.js',
  '/dist/login.js',
  '/js/log-shim.js',
  '/js/net-failover.js',
  '/manifest.json',
  '/favicon.svg',
  '/favicon-32.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
];

// ---- 安装：合并基础清单与构建产物清单，逐文件缓存，避免单个失败导致全部失败 ----
async function buildPrecacheList() {
  const urls = [...PRECACHE_URLS];
  try {
    const res = await fetch('/dist/sw-precache.json', { cache: 'no-store' });
    if (res.ok) {
      const { files } = await res.json();
      if (Array.isArray(files)) urls.push(...files.filter((f) => typeof f === 'string'));
    }
  } catch { /* 清单不可用（dev 模式等）时退回基础清单 */ }
  return urls;
}

// 带超时的 fetch：超时即 reject（由调用方容错），防止挂起拖死 install/activate
function fetchWithTimeout(url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  return fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    buildPrecacheList().then((urls) =>
      caches.open(STATIC_CACHE).then((cache) =>
        Promise.allSettled(urls.map((url) =>
          fetchWithTimeout(url, PRECACHE_FETCH_TIMEOUT_MS)
            .then((res) => { if (res.ok) cache.put(url, res); })
            .catch(() => {})
        ))
      )
    )
  );
  self.skipWaiting();
});

// ---- 激活：清理旧版缓存 + 自愈补全缺失的预缓存项 ----
// 背景：弱网环境下 install 的预缓存可能部分失败（allSettled 容错静默跳过），
// 缺失的 chunk 会让 app.js module 链断裂导致死页，且 SW 不再次安装就永不自愈。
// 因此每次激活时校验清单，缺什么补什么。
self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith('wemusic-') && k !== STATIC_CACHE && k !== IMG_CACHE && !k.startsWith(DATA_CACHE_PREFIX))
          .map((k) => caches.delete(k))
      );
      try {
        const urls = await buildPrecacheList();
        const cache = await caches.open(STATIC_CACHE);
        await Promise.all(urls.map(async (url) => {
          if (await cache.match(url)) return;
          try {
            const res = await fetchWithTimeout(url, PRECACHE_FETCH_TIMEOUT_MS);
            if (res.ok) await cache.put(url, res);
          } catch { /* 单个补全失败不阻塞激活 */ }
        }));
      } catch { /* 清单不可用时跳过自愈 */ }
    })()
  );
  self.clients.claim();
});

// ---- 请求拦截 ----
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);

  // API 请求：
  //  - GET 且命中读缓存白名单 → Network First，失败时回退该账号的上次成功缓存
  //  - 其余（写操作/播放等实时接口）→ 网络直通
  if (url.pathname.startsWith('/api/')) {
    if (e.request.method === 'GET' && API_CACHEABLE_RE.test(url.pathname)) {
      e.respondWith(apiNetworkFirst(e.request));
    } else {
      e.respondWith(
        fetch(e.request).catch(() =>
          new Response(JSON.stringify({ error: '网络不可用' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          })
        )
      );
    }
    return;
  }

  // Bilibili 播放器 iframe（跨域）：直接走网络
  if (url.hostname.includes('bilibili.com') || url.hostname.includes('bilivideo.com')) {
    e.respondWith(
      fetch(e.request).catch(() =>
        new Response('', { status: 503 })
      )
    );
    return;
  }

  // 专辑封面图（QQ 音乐 CDN）：Stale While Revalidate
  if (url.hostname.includes('y.qq.com') || url.hostname.includes('gtimg.com')) {
    e.respondWith(staleWhileRevalidate(e.request, IMG_CACHE));
    return;
  }

  // 构建产物 chunks（hash 命名，内容不可变）：Cache First。
  // 命中即返回、零网络依赖；未命中走网络并缓存。
  if (url.pathname.startsWith('/dist/chunks/')) {
    e.respondWith(cacheFirst(e.request, STATIC_CACHE));
    return;
  }

  // 其余静态资源（HTML / 入口 JS / CSS）：Network First（优先网络确保最新，离线回退缓存）
  e.respondWith(networkFirst(e.request, STATIC_CACHE));
});

// ---- API 读缓存：Network First + 失败回退 ----
// 安全：登录态主载体是 httpOnly Cookie，JS 读不到，因此无法按 Authorization 头分桶。
// 若继续按头分桶，所有 Cookie 用户会落进同一个 'anon' 桶 → 跨账号串数据。
// 故：仅对显式带 Bearer 头的请求启用缓存（改造前的旧客户端），
// Cookie 用户走网络直通（网络失败由前端 api() 的重试与错误提示兜底）。
function _authBucket(authHeader) {
  let h = 0;
  const s = authHeader || 'anon';
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return `${DATA_CACHE_PREFIX}-${h >>> 0}`;
}

async function apiNetworkFirst(request) {
  const authHeader = request.headers.get('Authorization');
  // 无 Bearer 头 = Cookie 会话：不分桶、不缓存，避免跨账号串数据
  if (!authHeader) return fetch(request);
  const bucket = _authBucket(authHeader);
  const cache = await caches.open(bucket);
  try {
    const response = await fetch(request);
    // 只缓存成功响应：401/403 绝不能进缓存，否则登录态失效后仍会拿到旧数据
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request, IGNORE_SEARCH);
    if (cached) return cached;
    return new Response(JSON.stringify({ error: '网络不可用' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// Cache First：先找缓存，缓存没有再走网络并缓存结果
async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, IGNORE_SEARCH);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(cacheName);
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    return new Response('网络不可用', { status: 503, headers: { 'Content-Type': 'text/plain;charset=utf-8' } });
  }
}

// Network First：优先走网络拿最新内容，网络失败再回退缓存。
// 注意 cache:'no-cache'：CF 的 Browser Cache TTL 会把 JS 的 max-age 改写成
// 4 小时，若用默认缓存语义，"网络优先"实际拿到的是浏览器 HTTP 缓存里的
// 旧资源，导致部署后最长 4 小时无法更新。强制每次与服务器 revalidate（304 很快）。
//
// ⚠️ 回退必须校验版本：入口模块（app.js / login.js）内部 import 的 chunk 带
// 内容 hash。若回退到旧版入口，它引用的旧 chunk 已被构建产物替换 → 404 →
// ES module 链断裂 → 页面框架正常但 init() 永不执行（表现为「能登录但无数据」）。
// 企业安全客户端（IOA）拦截或挂起 fetch 时正好会走到这条回退路径。
async function networkFirst(request, cacheName) {
  try {
    const response = await fetch(request, { cache: 'no-cache' });
    if (response.ok) {
      const cache = await caches.open(cacheName);
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    const url = new URL(request.url);
    const isEntry = /^\/dist\/(app|login)\.js$/.test(url.pathname);
    const cache = await caches.open(cacheName);
    const cached = await cache.match(request, IGNORE_SEARCH);
    if (!cached) {
      return new Response('网络不可用', { status: 503, headers: { 'Content-Type': 'text/plain;charset=utf-8' } });
    }
    if (!isEntry) return cached;

    // 入口模块：确认缓存版本引用的 chunk 都还在预缓存清单里，否则视为过期。
    // 过期就返回 503 让页面走正常失败路径，而不是给出一个必然断裂的旧模块。
    try {
      const body = await cached.clone().text();
      const manifestRes = await fetch('/dist/sw-precache.json', { cache: 'no-store' });
      if (!manifestRes.ok) return cached; // 拿不到清单时保守放行
      const { files } = await manifestRes.json();
      const available = new Set(Array.isArray(files) ? files : []);
      const refs = [...body.matchAll(/chunks\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]+\.js/g)].map((m) => `/dist/${m[0]}`);
      const missing = refs.filter((r) => !available.has(r));
      if (missing.length) {
        console.warn('[sw] 缓存的入口模块已过期，引用了不存在的 chunk:', missing.join(', '));
        return new Response('入口模块已过期，请刷新重试', {
          status: 503,
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        });
      }
    } catch { return cached; }
    return cached;
  }
}

// Stale While Revalidate：先返回缓存，后台更新缓存
async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const fetchPromise = fetch(request).then((response) => {
    if (response.ok) cache.put(request, response.clone());
    return response;
  }).catch(() => null);
  return cached || fetchPromise;
}
