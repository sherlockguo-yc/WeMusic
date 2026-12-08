// WeMusic 全量日志持久化前端 shim。
//
// 必须以经典（非 module）<script> 方式、在 /dist/app.js /dist/login.js 之前加载：
// 1. type="module" 脚本天然延迟执行（deferred），且 Vite/Rollup 打包后 chunk 之间
//    的 import 顺序由构建工具决定，不保证与源码里的 import 顺序一致；
// 2. 经典同步 <script> 会在浏览器解析到它时立即执行，只要这个标签在 HTML 中位于
//    所有模块脚本之前，就一定先于它们运行——这是唯一能保证"最早时机"的方式。
//
// 因此这个文件不参与 Vite 构建，作为纯静态文件由 public/js/ 直接提供。
(function () {
  'use strict';
  var TOKEN_KEY = 'wemusic_token';
  var FLUSH_INTERVAL = 5000; // 5 秒
  var FLUSH_THRESHOLD = 20;  // 攒够 20 条立即上报
  var MAX_QUEUE = 200;       // 长时间离线时的队列上限，防止无限增长

  var queue = [];
  var timer = null;

  function toMsg(args) {
    var parts = [];
    for (var i = 0; i < args.length; i++) {
      var a = args[i];
      if (typeof a === 'string') parts.push(a);
      else if (a instanceof Error) parts.push(a.stack || a.message);
      else {
        try { parts.push(JSON.stringify(a)); } catch (e) { parts.push(String(a)); }
      }
    }
    return parts.join(' ');
  }

  function enqueue(level, args) {
    if (queue.length >= MAX_QUEUE) queue.shift(); // 队满时丢最老的一条
    queue.push({ level: level, message: toMsg(args), ts: Date.now() });
    if (queue.length >= FLUSH_THRESHOLD) flush(false);
    else if (!timer) timer = setTimeout(function () { flush(false); }, FLUSH_INTERVAL);
  }

  function flush(useBeacon) {
    if (timer) { clearTimeout(timer); timer = null; }
    if (queue.length === 0) return;
    var events = queue;
    queue = [];
    var body = JSON.stringify({ events: events });

    // 页面卸载时用 sendBeacon（不支持自定义头，退化为不带认证的匿名上报，但保证发得出去）
    if (useBeacon && navigator.sendBeacon) {
      try {
        navigator.sendBeacon('/api/logs/client', new Blob([body], { type: 'application/json' }));
        return;
      } catch (e) { /* 回退到 fetch */ }
    }

    var headers = { 'Content-Type': 'application/json' };
    try {
      var token = localStorage.getItem(TOKEN_KEY);
      if (token) headers.Authorization = 'Bearer ' + token;
    } catch (e) { /* localStorage 不可用（隐私模式等），跳过认证头 */ }

    fetch('/api/logs/client', { method: 'POST', headers: headers, body: body, keepalive: true, credentials: 'same-origin' }).catch(function () {
      /* 上报失败静默丢弃，不影响正常使用；下一批日志仍会正常尝试上报 */
    });
  }

  var origLog = console.log.bind(console);
  var origWarn = console.warn.bind(console);
  var origError = console.error.bind(console);

  console.log = function () { origLog.apply(console, arguments); enqueue('info', arguments); };
  console.warn = function () { origWarn.apply(console, arguments); enqueue('warn', arguments); };
  console.error = function () { origError.apply(console, arguments); enqueue('error', arguments); };

  // 容错绑定：企业安全客户端（如 IOA）注入的钩子会让 addEventListener 抛错，
  // 未捕获会中断本脚本剩余逻辑（上报兜底失效）。
  function safeOn(target, type, fn) {
    try { target.addEventListener(type, fn); } catch (e) { origWarn.call(console, '[log-shim] 绑定 ' + type + ' 失败', e && e.message); }
  }
  safeOn(window, 'beforeunload', function () { flush(true); });
  safeOn(window, 'pagehide', function () { flush(true); });

  // ---- 凭证诊断探针（临时）----
  // 上报本页实际携带的 Cookie / Bearer 情况，用于定位手机端登录态被链路剥离的问题。
  // 服务端 /api/diag/credentials 只记录「有没有」，不记录值。
  try {
    var probeUrl = '/api/diag/credentials?_t=' + Date.now() + '&p=' + encodeURIComponent(location.pathname);
    fetch(probeUrl, { credentials: 'same-origin', cache: 'no-store' }).catch(function () {});
  } catch (e) { /* 诊断失败不影响页面 */ }

  // ---- 模块求值中断兜底 ----
  // 背景：app.js 是 ES module，若其顶层在 init() 之前抛错（企业安全客户端注入的钩子、
  // 元素缺失等），整个模块求值中断，init() 永不执行 —— 表现为「页面能打开、能登录，
  // 但一个数据请求都不发」。此时任何写在 app.js 内部的兜底都不会运行，因此必须由本经典
  // 脚本（早于 module 加载、不受 module 求值影响）检测并恢复。
  //
  // 判据：main.js 在 init() 真正开始时设置 window.__wmInitStarted。
  // 不能用 window.__state —— 它在 init() 之前就赋值了，无法反映 init 是否执行，
  // 会把「未登录正常跳转」误判成中断并重复插入入口模块（导致接口重复请求）。
  if (location.pathname !== '/login.html' && !location.pathname.endsWith('/login.html')) {
    setTimeout(function () {
      if (window.__wmInitStarted) return; // init 已启动，无需干预
      if (location.pathname.indexOf('login.html') >= 0) return; // 已跳转登录页
      origWarn.call(console, '[boot-guard] 检测到 app.js 模块求值中断，尝试恢复');
      // 不带查询串：SW 预缓存按无参数 URL 存储，带参数会绕过缓存且可能被当成另一个模块。
      // 同一 URL 的 module 重复插入不会重新求值，因此先移除已有入口再插入。
      var old = document.querySelector('script[type="module"][src*="/dist/app.js"]');
      if (old && old.parentNode) old.parentNode.removeChild(old);
      var s = document.createElement('script');
      s.type = 'module';
      s.src = '/dist/app.js';
      s.onerror = function () { origWarn.call(console, '[boot-guard] 恢复失败'); };
      document.head.appendChild(s);
    }, 3000);
  }
})();
