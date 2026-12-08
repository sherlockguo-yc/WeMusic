// ---------------- 工具函数 ----------------
import * as offline from './offlineCache.js';

/**
 * 缺失元素的空替身：任何属性读写与方法调用都不抛错。
 *
 * 背景：项目里有 110+ 处 `$('id').onclick = fn`、以及大量
 * `$('id').classList.add(...)`、`$('id').focus()` 这类调用。元素缺失时
 * getElementById 返回 null，任何属性访问都会立即抛 TypeError，
 * 中断调用链 —— 若是模块顶层或 init*() 内，会连带中断 main.js 求值，
 * 使 init() 永不执行（表现为「页面能打开、能登录，但无任何数据请求」）。
 *
 * 用 Proxy 让替身吸收所有属性赋值、读取与方法调用，避免逐处改造：
 *  - 赋值：静默成功
 *  - 读取：已知 DOM 属性返回安全空值，未知属性返回一个「安全空函数」
 *    （调用它返回自身，因此链式调用也不会抛错）
 *  - classList / style / dataset：返回自身，支持 contains()/add()/width 赋值
 */
const _safeFn = () => NULL_EL;
const NULL_EL = new Proxy(_safeFn, {
  get(_t, prop) {
    if (prop === Symbol.toPrimitive) return () => '';
    if (prop === 'then') return undefined;          // 避免被当成 thenable
    if (prop === Symbol.iterator) return undefined;
    switch (prop) {
      case 'style':
      case 'dataset':
      case 'parentNode':
      case 'parentElement':
        return NULL_EL;                              // 链式访问继续吸收
      case 'classList':
        // contains/toggle/remove 必须返回 falsy：
        // 业务里大量 `if ($('x').classList.contains('show'))`，
        // 若返回真值会把「元素不存在」误判成「面板已打开」。
        return NULL_CLASS_LIST;
      case 'value':
      case 'textContent':
      case 'innerHTML':
      case 'innerText':
      case 'className':
      case 'id':
      case 'src':
      case 'href':
        return '';
      case 'checked':
      case 'disabled':
      case 'hidden':
      case 'selected':
        return false;
      case 'length':
      case 'offsetWidth':
      case 'offsetHeight':
      case 'clientWidth':
      case 'clientHeight':
      case 'scrollTop':
      case 'scrollHeight':
        return 0;
      default:
        return _safeFn;                              // 未知属性 → 可调用的空函数
    }
  },
  set() { return true; },               // 赋值静默成功
  apply() { return NULL_EL; },          // 当函数调用返回自身
  has() { return false; },
});

// classList 替身：读操作返回 falsy，写操作静默成功
const NULL_CLASS_LIST = {
  add() {}, remove() {}, toggle() {}, replace() {},
  contains() { return false; },
  get length() { return 0; },
};

/**
 * 取元素。元素不存在时返回 NULL_EL 而非 null：
 * 读取返回安全的空值、赋值静默成功、方法调用返回自身，从而不会中断调用链。
 *
 * 注意：需要严格判空的逻辑请用 `document.getElementById(id)` 显式判断，
 * 或用 `isMissing(el)`。
 */
export const $ = (id) => document.getElementById(id) || NULL_EL;

/** 判断 $() 是否拿到了真实元素（NULL_EL 不是真 DOM 节点） */
export const isMissing = (el) => !el || el === NULL_EL;

/**
 * 容错注册事件监听。
 *
 * 背景：部分企业安全客户端（如腾讯 IOA）会向页面注入 jshost 钩子，
 * 在 addEventListener 注册特定事件时抛错（实测 `addEL_hook` 抛 GETJSURL）。
 * 若事件绑定直接写在模块顶层且未捕获，异常会中断整个模块求值，
 * 导致后续 init() 永不执行 —— 表现为「页面能打开、能登录，但一个数据请求都不发」。
 *
 * 因此模块顶层的事件绑定应走本函数：绑定失败只告警，不阻断初始化。
 *
 * @param {EventTarget} target
 * @param {string} type
 * @param {EventListener} handler
 * @param {boolean|AddEventListenerOptions} [options]
 * @returns {boolean} 是否绑定成功
 */
export function safeOn(target, type, handler, options) {
  if (!target || typeof target.addEventListener !== 'function') return false;
  try {
    target.addEventListener(type, handler, options);
    return true;
  } catch (e) {
    console.warn(`[safeOn] 绑定 ${type} 失败（可能被安全客户端注入的钩子拦截）: ${e && e.message}`);
    return false;
  }
}

// Lucide SVG 图标（放在 utils.js 避免被 manualChunks 拆分到独立 chunk 时出现 TDZ 错误）
// 注意：这里的"播放/暂停"图标用于"自动连播"开关，不是控制音乐播放
export const PLAY_ICON  = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>';  // 自动连播已暂停 → 点击恢复
export const PAUSE_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>'; // 自动连播进行中 → 点击暂停
export const LOADING_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="spin"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>'; // 加载中（Lucide Loader2）

// 离线缓存相关图标（Lucide）
export const OFFLINE_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 2l20 20"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M2 8.82a15 15 0 0 1 4.17-2.65"/><path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76"/><path d="M16.85 11.25a10 10 0 0 1 2.22 1.68"/><path d="M5 13a10 10 0 0 1 5.24-2.76"/><path d="M12 20h.01"/></svg>'; // 离线播放标
export const CACHE_ICON   = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>'; // 已临时缓存（弱化角标）
export const PIN_ICON     = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" x2="2" y1="12" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" x2="6.01" y1="16" y2="16"/><line x1="10" x2="10.01" y1="16" y2="16"/></svg>'; // 已缓存到本地（强调角标）
export const X_ICON      = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>'; // 关闭/移除
export const CHEVRON_RIGHT = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>'; // 折叠指示器（收起）
export const CHEVRON_DOWN  = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>'; // 折叠指示器（展开）

// 歌曲行缓存状态角标：'pinned'（主动缓存，强调）| 'temp'（被动临时，弱化）| null（无）
export function cacheBadgeHtml(status) {
  if (status === 'pinned') return `<span class="cache-badge pinned" title="已缓存到本地">${PIN_ICON}</span>`;
  if (status === 'temp') return `<span class="cache-badge temp" title="已临时缓存">${CACHE_ICON}</span>`;
  return '';
}

// 刷新页面所有歌曲行的缓存角标（一次 list 批量查，避免逐首 get）
export async function refreshCacheBadges() {
  let entries = null;
  try { entries = await offline.list(); } catch { return; }
  const byBvid = new Map();
  const byNameSinger = new Map();   // name__singer → entry（bvid 为空时降级匹配）
  for (const e of entries) {
    byBvid.set(e.key, e);
    const ns = e.song?.name && e.song?.singer ? `${e.song.name}__${e.song.singer}` : null;
    if (ns) byNameSinger.set(ns, e);  // 同歌名+歌手覆盖写（后缓存的最准）
  }
  document.querySelectorAll('.cache-badge-slot[data-bvid]').forEach((slot) => {
    const bvid = slot.dataset.bvid;
    if (bvid) {
      const e = byBvid.get(bvid);
      const st = e && e.audio ? (e.pinned ? 'pinned' : 'temp') : null;
      slot.innerHTML = cacheBadgeHtml(st);
    } else {
      // 搜索/歌手/专辑结果无 bvid → 按歌名+歌手降级匹配本地缓存
      const key = `${slot.dataset.name || ''}__${slot.dataset.singer || ''}`;
      const e = key ? byNameSinger.get(key) : null;
      const st = e && e.audio ? (e.pinned ? 'pinned' : 'temp') : null;
      slot.innerHTML = cacheBadgeHtml(st);
    }
  });
}

// 缓存落盘变化后自动刷新角标（非浏览器环境如单测跳过注册，避免 window 未定义）
// 用 safeOn：顶层绑定被安全客户端钩子打断会中断整个 utils chunk（所有模块都依赖它）。
if (typeof window !== 'undefined') {
  safeOn(window, 'offline_cache_changed', () => { refreshCacheBadges().catch(() => {}); });
}

// 不喜欢图标：空心（默认） / 实心（已不喜欢）
// 实心态：心形用 currentColor 填充成灰色，斜线用固定深灰 #666 确保在填充上仍可见
export const BROKEN_HEART_OUTLINE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/><line x1="3" y1="3" x2="21" y2="21"/></svg>';
export const BROKEN_HEART_FILLED  = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/><line x1="3" y1="3" x2="21" y2="21" stroke="#6b6b6b"/></svg>';

// 统一歌曲列表列头（避免 search.js / playlist-ui.js 重复定义）
export const songColHeader = `<div class="song-row-head">
  <span class="h-idx">#</span>
  <span class="h-name">歌名</span>
  <span class="h-singer">歌手</span>
  <span class="h-album">专辑</span>
  <span class="h-bookmark"></span>
  <span class="h-dur">时长</span>
  <span class="h-ops">操作</span>
</div>`;

export function fmtDur(sec) {
  sec = Number(sec) || 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function fmtTotal(sec) {
  sec = Number(sec) || 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h} 小时 ${m} 分`;
  return `${m} 分`;
}

export function fmtMin(sec) {
  sec = Number(sec) || 0;
  if (sec < 60) return '0m';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h}h${m}m`;
  return `${m}m`;
}

/** 四舍五入到分钟的中文格式：90 → "2 分钟" */
export function fmtFullMin(sec) {
  if (!sec) return '0 分钟';
  const m = Math.round(Number(sec) / 60);
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60), rm = m % 60;
  return `${h} 小时${rm ? ` ${rm} 分钟` : ''}`;
}

export function fmtSec(sec) {
  sec = Number(sec) || 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h}小时${m}分`;
  return `${m}分钟`;
}

export function fmtPlay(n) {
  n = Number(n) || 0;
  if (n >= 1e8) return (n / 1e8).toFixed(1) + '亿';
  if (n >= 1e4) return (n / 1e4).toFixed(1) + '万';
  return String(n);
}

export function esc(str) {
  return String(str || '').replace(/[&<>"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])
  );
}

/** 周报/月报排名徽章 HTML */
export const rankBadge = (i) => `<span class="wr-rank r${i + 1 <= 3 ? i + 1 : 0}">${i + 1}</span>`;

export function debounce(fn, delay) {
  let t;
  return function (...args) { clearTimeout(t); t = setTimeout(() => fn.apply(this, args), delay); };
}

let toastTimer;
export function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

export function biliEmbed(bvid, startSec = 0) {
  // danmaku=1 默认开启，用户可通过 B 站播放器内置按钮开关
  //
  // B 站嵌入播放器会记住同一 bvid 的历史进度并自动恢复。
  // 解决方案：
  //   1. 加随机 _ts 参数使每次 URL 唯一 → B 站无法匹配历史记录 → 不恢复进度
  //   2. 从头播时传 t=1（t=0 被 B 站忽略）；回前台对齐进度时传实际秒数
  const ts = Date.now(); // 每次唯一，破坏 B 站的历史进度缓存
  const t = startSec > 1 ? Math.floor(startSec) : 1;
  return `https://player.bilibili.com/player.html?bvid=${bvid}&autoplay=1&high_quality=1&danmaku=1&as_wide=1&muted=0&t=${t}&_ts=${ts}`;
}

export function albumCover(albumMid, size = 300) {
  if (!albumMid) return '';
  return `https://y.qq.com/music/photo_new/T002R${size}x${size}M000${albumMid}.jpg`;
}

export function singerAvatar(mid, size = 150) {
  if (!mid) return '';
  return 'https://y.gtimg.cn/music/photo_new/T001R' + size + 'x' + size + 'M000' + mid + '.jpg';
}

export function playlistCoverHtml(mids = []) {
  const cells = [];
  const ph = '<div class="ph"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>';
  for (let i = 0; i < 4; i++) {
    const mid = mids[i];
    cells.push(
      mid
        ? `<img src="${albumCover(mid, 150)}" loading="lazy" data-fb="${esc(ph)}" onerror="this.outerHTML=this.dataset.fb" />`
        : ph
    );
  }
  return `<div class="pl-grid-cover">${cells.join('')}</div>`;
}

export function uiPrompt(title, defaultVal = '') {
  return new Promise((resolve) => {
    const mask = $('promptModal');
    const input = $('promptInput');
    $('promptTitle').textContent = title;
    input.value = defaultVal;
    // 隐藏双输入弹窗可能残留的 label
    $('promptLabel1').style.display = 'none';
    $('promptLabel2').style.display = 'none';
    $('promptInput2').style.display = 'none';
    mask.classList.add('show');
    setTimeout(() => { input.focus(); input.select(); }, 30);
    const done = (val) => {
      mask.classList.remove('show');
      $('promptOk').onclick = null;
      $('promptCancel').onclick = null;
      input.onkeydown = null;
      mask.onclick = null;
      resolve(val);
    };
    $('promptOk').onclick = () => done(input.value.trim() || null);
    $('promptCancel').onclick = () => done(null);
    mask.onclick = (e) => { if (e.target === mask) done(null); };
    input.onkeydown = (e) => {
      if (e.key === 'Enter') done(input.value.trim() || null);
      else if (e.key === 'Escape') done(null);
    };
  });
}

/** 双输入弹窗：一个弹窗里同时编辑两个字段（如歌单名 + 简介）
 * @param title 弹窗标题
 * @param label1 第一个输入框的 label 文字（必传，会一直显示在 input 上方）
 * @param val1 第一个输入框的值
 * @param label2 第二个输入框的 label 文字（必传）
 * @param val2 第二个输入框的值 */
export function uiPromptDual(title = '', label1 = '', val1 = '', label2 = '', val2 = '') {
  return new Promise((resolve) => {
    const mask = $('promptModal');
    const input1 = $('promptInput');
    const input2 = $('promptInput2');
    const labelEl1 = $('promptLabel1');
    const labelEl2 = $('promptLabel2');
    $('promptTitle').textContent = title || '';
    labelEl1.textContent = label1;
    labelEl1.style.display = '';
    input1.placeholder = '';
    input1.value = val1;
    input1.style.display = '';
    labelEl2.textContent = label2;
    labelEl2.style.display = '';
    input2.placeholder = '';
    input2.value = val2;
    input2.style.display = '';
    mask.classList.add('show');
    setTimeout(() => { input1.focus(); input1.select(); }, 30);
    const done = (cancel) => {
      mask.classList.remove('show');
      $('promptOk').onclick = null;
      $('promptCancel').onclick = null;
      input1.onkeydown = null;
      input2.onkeydown = null;
      mask.onclick = null;
      input2.style.display = 'none';
      labelEl2.style.display = 'none';
      if (cancel) return resolve(null);
      resolve({ val1: input1.value.trim() || null, val2: input2.value.trim() || null });
    };
    $('promptOk').onclick = () => done(false);
    $('promptCancel').onclick = () => done(true);
    mask.onclick = (e) => { if (e.target === mask) done(true); };
    const onKey = (e) => {
      if (e.key === 'Enter') { if (e.target === input1) input2.focus(); else done(false); }
      else if (e.key === 'Escape') done(true);
    };
    input1.onkeydown = onKey;
    input2.onkeydown = onKey;
  });
}

export function uiConfirm(message) {
  return new Promise((resolve) => {
    const mask = $('promptModal');
    const input = $('promptInput');
    $('promptTitle').textContent = message;
    input.style.display = 'none';
    // 隐藏双输入弹窗可能残留的 label / input2
    $('promptLabel1').style.display = 'none';
    $('promptLabel2').style.display = 'none';
    $('promptInput2').style.display = 'none';
    mask.classList.add('show');
    const done = (val) => {
      mask.classList.remove('show');
      input.style.display = '';
      $('promptOk').onclick = null;
      $('promptCancel').onclick = null;
      mask.onclick = null;
      document.removeEventListener('keydown', onKey);
      resolve(val);
    };
    const onKey = (e) => { if (e.key === 'Escape') done(false); };
    safeOn(document, 'keydown', onKey);
    $('promptOk').onclick = () => done(true);
    $('promptCancel').onclick = () => done(false);
    mask.onclick = (e) => { if (e.target === mask) done(false); };
  });
}

// 选项弹窗：展示一个可选列表（单选），返回所选项的 value
// options: [{ value, label, desc? }]   currentValue: 当前值（高亮显示）
export function uiChoice(title, message, options, currentValue = null) {
  return new Promise((resolve) => {
    const mask = document.createElement('div');
    mask.className = 'modal-mask show';
    mask.innerHTML = `
      <div class="modal modal-sm">
        <h3>${esc(title)}</h3>
        ${message ? `<div class="choice-message">${esc(message)}</div>` : ''}
        <div class="choice-list"></div>
        <div class="prompt-actions">
          <button class="btn sm choice-cancel">取消</button>
        </div>
      </div>
    `;
    document.body.appendChild(mask);

    const list = mask.querySelector('.choice-list');
    options.forEach((opt) => {
      const row = document.createElement('div');
      row.className = 'choice-row' + (opt.value === currentValue ? ' selected' : '');
      row.innerHTML = `
        <div class="choice-radio"><span class="choice-dot"></span></div>
        <div class="choice-content">
          <div class="choice-label">${esc(opt.label)}</div>
          ${opt.desc ? `<div class="choice-desc">${esc(opt.desc)}</div>` : ''}
        </div>
      `;
      row.onclick = () => done(opt.value);
      list.appendChild(row);
    });

    const cleanup = () => {
      mask.remove();
      document.removeEventListener('keydown', onKey);
    };
    const done = (val) => { cleanup(); resolve(val); };
    const onKey = (e) => { if (e.key === 'Escape') done(null); };
    mask.querySelector('.choice-cancel').onclick = () => done(null);
    mask.onclick = (e) => { if (e.target === mask) done(null); };
    safeOn(document, 'keydown', onKey);
  });
}

// 格式化时间戳为可读格式
export function fmtTime(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ---- 全局 tooltip：统一 stats.js / playlist-ui.js 两套实现 ----
let _tipEl = null;

/** 初始化全局 tooltip（模块导入后调用一次即可） */
export function initGlobalTooltip() {
  if (_tipEl) return;
  _tipEl = document.createElement('div');
  _tipEl.style.cssText = 'display:none;position:fixed;z-index:9999;background:var(--bg-card);border:1px solid var(--border);border-radius:6px;padding:5px 10px;font-size:12px;color:var(--text);pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,.15);white-space:nowrap';
  document.body.appendChild(_tipEl);
  safeOn(document, 'mouseover', (e) => {
    const el = e.target.closest('[data-tip]');
    if (!el) return;
    _tipEl.innerHTML = el.dataset.tip;
    _tipEl.style.display = 'block';
    const onMove = (ev) => { _tipEl.style.left = (ev.clientX + 12) + 'px'; _tipEl.style.top = (ev.clientY - 28) + 'px'; };
    onMove(e); safeOn(el, 'mousemove', onMove, { once: true });
    const hide = () => { _tipEl.style.display = 'none'; el.removeEventListener('mouseleave', hide); };
    safeOn(el, 'mouseleave', hide);
  });
}

/** 给元素设置 tooltip 内容（配合 initGlobalTooltip 使用） */
export function setTooltip(el, html) {
  el.removeAttribute('title');
  el.dataset.tip = html;
}

// ---- 候选弹窗共享逻辑（ui.js / lyrics.js 共用） ----

/** 拉取已屏蔽源列表（歌词类型会带上 name/singer 以便服务端做旧数据元信息回填） */
export async function fetchBlockedList(api, songKey, type, extra) {
  try {
    const params = new URLSearchParams({ song: songKey, type });
    // lyrics 类型：传歌名+歌手触发服务端回填；video 类型：暂不传
    if (type === 'lyrics' && extra) {
      if (extra.name) params.set('name', extra.name);
      if (extra.singer) params.set('singer', extra.singer);
    }
    const r = await api(`/stats/blocked/full?${params.toString()}`);
    return r.list || [];
  } catch { console.warn('获取屏蔽列表失败'); return []; }
}

// localStorage key 存储被屏蔽源的展示元信息：sourceId → { name, artist, source }
const BLOCKED_META_KEY = 'wemusic_blocked_meta';

/** 获取被屏蔽源元信息缓存 */
export function getBlockedMeta() {
  try { return JSON.parse(localStorage.getItem(BLOCKED_META_KEY) || '{}'); }
  catch { return {}; }
}

/** 保存被屏蔽源的展示信息到 localStorage */
export function saveBlockedMeta(sourceId, meta) {
  const all = getBlockedMeta();
  all[String(sourceId)] = meta;
  // 限制缓存大小，保留最近 200 条
  const entries = Object.entries(all);
  if (entries.length > 200) {
    for (let i = 0; i < entries.length - 200; i++) delete all[entries[i][0]];
  }
  localStorage.setItem(BLOCKED_META_KEY, JSON.stringify(all));
}

/** 已屏蔽源 HTML 片段（typePrefix: 'cand' 或 'candLyrics'） */
export function blockedSectionHtml(blockedList, typePrefix = 'cand') {
  if (!blockedList.length) return '';
  const idKey = typePrefix === 'cand' ? 'bvid' : 'source_id';
  const localMeta = getBlockedMeta();  // 兜底：旧数据没有服务端元信息时用
  return `
    <div class="cand-blocked-section">
      <button class="cand-blocked-toggle" id="${typePrefix}BlockedToggle">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
        已屏蔽的源（${blockedList.length}）
      </button>
      <div class="cand-blocked-list" id="${typePrefix}BlockedList" style="display:none">
        ${blockedList.map(b => {
          // 优先用服务端存的元信息（DB 永久保存），再用 localStorage 兜底
          const hasServerMeta = b.name;
          const hasLocalMeta = !hasServerMeta && localMeta[String(b.source_id)]?.name;
          const name = b.name || (localMeta[String(b.source_id)]?.name);
          const artist = b.artist || (localMeta[String(b.source_id)]?.artist);
          const serverLabel = b.source_label;
          const localSource = localMeta[String(b.source_id)]?.source;
          const platformLabel = serverLabel || (localSource === 'qq' ? 'QQ音乐' : localSource === 'bili' ? 'B站' : '网易云');
          const isQQ = platformLabel === 'QQ音乐';
          const isBili = platformLabel === 'B站';
          const isQQClass = isQQ ? ' qq' : '';
          return `
          <div class="cand-blocked-row" data-${idKey}="${esc(b.source_id)}">
            <div class="cand-blocked-info">
              ${(hasServerMeta || hasLocalMeta) ? `
                <span class="cand-blocked-name">${esc(name)}</span>
                <span class="cand-blocked-detail"><span class="cand-source-tag${isQQClass}">${esc(platformLabel)}</span> ${esc(artist || '未知')}</span>
              ` : `<span class="cand-blocked-id">${esc(b.source_id)}</span>`}
            </div>
            <span class="cand-blocked-time">${new Date(b.blocked_at).toLocaleDateString()}</span>
            <button class="cand-unblock-btn" title="取消屏蔽"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9"/><polyline points="3 4 3 9 8 9"/></svg> 恢复</button>
          </div>`;
        }).join('')}
      </div>
    </div>`;
}

/** 绑定已屏蔽区域的折叠/恢复按钮事件 */
export function bindBlockedSection(listEl, api, songKey, type, typePrefix = 'cand') {
  const idKey = typePrefix === 'cand' ? 'bvid' : 'source_id';
  const toggle = listEl.querySelector(`#${typePrefix}BlockedToggle`);
  if (toggle) {
    toggle.onclick = () => {
      const bl = listEl.querySelector(`#${typePrefix}BlockedList`);
      if (bl) bl.style.display = bl.style.display === 'none' ? '' : 'none';
    };
  }
  listEl.querySelectorAll('.cand-unblock-btn').forEach(btn => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const row = btn.closest('.cand-blocked-row');
      const sourceId = row.dataset[idKey];
      try {
        await api('/stats/blocked', { method: 'DELETE', body: { song: songKey, type, sourceId } });
        row.remove();
        toast('已取消屏蔽');
      } catch (err) { toast('恢复失败：' + err.message); }
    };
  });
}

/** 给模态弹窗添加滚动提示遮罩：内容溢出时显示底部渐变箭头，滚到底部自动隐藏 */
export function setupScrollHint(modal) {
  const hint = modal.querySelector('.modal-scroll-hint');
  if (!hint) return;

  function check() {
    const canScroll = modal.scrollHeight > modal.clientHeight + 5;
    const atBottom = modal.scrollTop + modal.clientHeight >= modal.scrollHeight - 20;
    hint.classList.toggle('hidden', !canScroll || atBottom);
  }

  safeOn(modal, 'scroll', check, { passive: true });
  // 首次打开时检查（给渲染留时间）
  requestAnimationFrame(() => requestAnimationFrame(check));
}
