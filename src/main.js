// WeMusic 主应用入口
// 注：全量日志持久化的 console monkey-patch 由 public/js/log-shim.js（经典
// <script>，在 index.html 中于本模块之前加载）完成，此处不需要再 import。
import { Auth, api } from './api.js';
import { state } from './state.js';
import { $, initGlobalTooltip, safeOn } from './utils.js';
import { loadPlaylists, setActiveNav, initPlaylistUI } from './playlist-ui.js';
import { initPlayer, restoreSession, renderMode } from './player.js';
import { initQueue, loadHistory } from './queue.js';
import { initSearch } from './search.js';
import { initLyrics } from './lyrics.js';
import { initUI } from './ui.js';
import { initSettings, loadAvatar, loadPrefsFromServer, applyThemeSlots, activateTheme, deactivateTheme, openThemeSelector, openThemeEditor, loadPresets, refreshPresets } from './settings.js';
import { initStats, openDiscover } from './stats.js';
import * as offline from './offlineCache.js';

// 故障转移迁移：从域名入口自动切到 IPv6 直连时，登录态经 URL hash 带过来。
// 立即写入 localStorage 并清掉 hash（hash 不发送到服务器，但地址栏不宜久留）。
(function () {
  if (!location.hash.startsWith('#mig=')) return;
  try {
    const { token, user } = JSON.parse(decodeURIComponent(location.hash.slice(5)));
    if (token) {
      Auth.save(token, user ? JSON.parse(user) : null);
      console.log('[failover] 已迁移登录态:', user ? JSON.parse(user).username : '(null)');
    }
  } catch (e) { console.warn('[failover] 迁移登录态失败', e.message); }
  history.replaceState(null, '', location.pathname + location.search);
})();

// 登录拦截：保存当前 URL 到 sessionStorage，登录后恢复。
// 注意：登录态主载体是 httpOnly Cookie，JS 读不到，因此不能仅凭 !Auth.token 判定未登录
// （否则 Cookie 用户会被误踢到登录页）。改为交给 init() 请求 /api/auth/me 由服务端裁决，
// 401 时 api() 会自动跳转登录页。
if (!Auth.token) {
  try { sessionStorage.setItem('wemusic_redirect', location.href); } catch { /* 存储不可用时放弃恢复跳转 */ }
}

// 初始化全部模块
initGlobalTooltip(); // 全局 tooltip（stats / playlist-ui 共用）
offline.init().catch(e => console.warn('offline init failed', e)); // 打开 IndexedDB + 申请持久化存储
initSettings();
// Phase 1：控制台测试接口（Phase 2 后移除）
window.__theme = { activateTheme, deactivateTheme, applyThemeSlots, openThemeSelector, openThemeEditor, loadPresets, refreshPresets };
window.__state = state; // Phase 4：智能切换测试用，生产可删除
initPlayer();
initQueue();
initSearch();
initLyrics();
initUI();
initPlaylistUI();
initStats();

// 键盘快捷键
// 用 safeOn：企业安全客户端注入的钩子可能让 addEventListener 抛错，
// 直接写在顶层会中断整个模块求值，导致下面的 init() 永不执行。
safeOn(document, 'keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase();
  const typing = tag === 'input' || tag === 'textarea' || e.target.isContentEditable === true;
  if (e.key === 'Escape') {
    // 关闭浮层：优先关最上层的模态弹窗，再关歌词详情页，最后关小浮层
    // 顺序很重要：candModal 等模态弹窗可能盖在 lyricsPanel 上，必须先关
    const modals = ['candModal', 'addModal', 'promptModal', 'helpModal', 'settingsModal', 'importModal', 'posterModal', 'donateModal', 'feedbackModal'];
    for (const id of modals) {
      const el = document.getElementById(id);
      if (el?.classList.contains('show')) { el.classList.remove('show'); return; }
    }
    const lyricsPanel = document.getElementById('lyricsPanel');
    if (lyricsPanel?.classList.contains('show')) {
      import('./lyrics.js').then(({ closeLyricsPanel }) => closeLyricsPanel());
      return;
    }
    const ctxMenu = document.getElementById('ctxMenu');
    if (ctxMenu?.classList.contains('show')) { ctxMenu.classList.remove('show'); return; }
    const suggest = document.getElementById('searchSuggest');
    if (suggest?.classList.contains('show')) { suggest.classList.remove('show'); return; }
    const queueDrawer = document.getElementById('queueDrawer');
    if (queueDrawer?.classList.contains('show')) { queueDrawer.classList.remove('show'); return; }
    return;
  }
  if (e.key === '/' && !typing) { e.preventDefault(); document.getElementById('searchInput').focus(); return; }
  if (e.key === '?' && !typing) { e.preventDefault(); document.getElementById('helpModal').classList.toggle('show'); return; }
  if (typing) return;
  if (e.code === 'Space') {
    if (!state.current) return;
    e.preventDefault();
    document.getElementById('playPauseBtn').click();
  } else if (e.key === 'ArrowRight') {
    if (state.current) { e.preventDefault(); import('./player.js').then(({ playNext }) => playNext(false)); }
  } else if (e.key === 'ArrowLeft') {
    if (state.current) { e.preventDefault(); import('./player.js').then(({ playPrev }) => playPrev()); }
  }
});
// ---- 全局路由历史（支持前进后退） ----
// 关键：popstate 恢复视图时，视图内部会调 navPush()。此时不能用 pushState（会擦除前进历史），
// 而应该用 replaceState 替换当前历史条目，保持前进栈完整。
let _popstateView = null; // popstate 恢复时设为对应 view，navPush 消费后置 null

export function navPush(view, data) {
  const wasPop = !!_popstateView;
  console.log('[nav] navPush:', view, 'popstateView:', _popstateView || '(null)', 'len:', history.length);
  // 退出 share 视图时清理 body.share-view（恢复主区域滚动条）
  if (view !== 'share') document.body.classList.remove('share-view');
  // 年度总结是「我的数据」里的一个 tab，离开该视图要撤掉它的布局类，
  // 否则下次进入其它视图时 #main 仍保持不允许滚动 / 隐藏总览卡的状态。
  if (view !== 'stats') document.getElementById('main')?.classList.remove('stats-yearly');
  if (_popstateView) {
    history.replaceState({ view, data }, '', location.href);
    _popstateView = null;
  } else {
    history.pushState({ view, data }, '', location.href);
  }
  updateNavArrows();
}

async function restoreView(view, data) {
  console.log('[nav] restoreView:', view, 'data:', JSON.stringify(data));
  _popstateView = view;
  // 保险：5 秒后如果还没被 navPush 消费，自动清除（防止 import 失败等边缘情况卡住）
  const safetyView = view;
  setTimeout(() => {
    if (_popstateView === safetyView) {
      console.warn('[nav] _popstateView stuck at', safetyView, '— auto-clear');
      _popstateView = null;
    }
  }, 5000);
  if (view === 'admin' && data?.tab) import('./admin-panel.js').then(({ openAdminPanel }) => openAdminPanel(data.tab)).catch((e) => { console.error('[nav] admin restore fail:', e); _popstateView = null; });
  else if (view === 'admin')   import('./admin-panel.js').then(({ openAdminPanel }) => openAdminPanel()).catch((e) => { console.error('[nav] admin restore fail:', e); _popstateView = null; });
  else if (view === 'discover')    openDiscover();
  else if (view === 'search'  && data?.kw) { document.getElementById('searchInput').value = data.kw; import('./search.js').then(({ doSearch }) => doSearch()).catch((e) => { console.error('[nav] search restore fail:', e); _popstateView = null; }); }
  else if (view === 'artist'  && data?.mid) import('./search.js').then(({ openArtist }) => openArtist(data.mid, data.name)).catch((e) => { console.error('[nav] artist restore fail:', e); _popstateView = null; });
  else if (view === 'album'       && data?.mid) import('./search.js').then(({ openAlbum }) => openAlbum(data.mid, data.name)).catch((e) => { console.error('[nav] album restore fail:', e); _popstateView = null; });
  else if (view === 'share')       import('./share.js').then(({ renderSharePage }) => renderSharePage(data)).catch((e) => { console.error('[nav] share restore fail:', e); _popstateView = null; });
  else if (view === 'stats')       import('./stats.js').then(({ openStats }) => openStats()).catch((e) => { console.error('[nav] stats restore fail:', e); _popstateView = null; });
  else if (view === 'savedAlbums') import('./stats.js').then(({ openSavedAlbums }) => openSavedAlbums()).catch((e) => { console.error('[nav] savedAlbums restore fail:', e); _popstateView = null; });
  else if (view === 'likes')   import('./stats.js').then(({ openLikesPage }) => openLikesPage()).catch((e) => { console.error('[nav] likes restore fail:', e); _popstateView = null; });
  else if (view === 'favorites') import('./favorites.js').then(({ openFavoritesPage }) => openFavoritesPage()).catch((e) => { console.error('[nav] favorites restore fail:', e); _popstateView = null; });
  else if (view === 'offline') import('./offline-page.js').then(({ openOfflinePage }) => openOfflinePage()).catch((e) => { console.error('[nav] offline restore fail:', e); _popstateView = null; });
  else if (view === 'my') import('./my-page.js').then(({ openMyPage }) => openMyPage()).catch((e) => { console.error('[nav] my restore fail:', e); _popstateView = null; });
  else if (view === 'playlist' && data?.id) import('./playlist-ui.js').then(({ openPlaylist }) => openPlaylist(data.id)).catch((e) => { console.error('[nav] playlist restore fail:', e); _popstateView = null; });
}


// 顶栏前进后退按钮
function updateNavArrows() {
  // 后退：history.length > 1（有历史可退）
  const back = document.getElementById('navBack');
  const fwd = document.getElementById('navFwd');
  if (back) back.disabled = history.length <= 1;
  if (fwd) fwd.disabled = false;
}
// 元素缺失不应中断模块求值（与 safeOn 同一原则）
const _navBack = document.getElementById('navBack');
const _navFwd = document.getElementById('navFwd');
if (_navBack) _navBack.onclick = () => history.back();
if (_navFwd) _navFwd.onclick = () => history.forward();

// 导航箭头由 navPush / popstate 分别更新，不再猴子补丁 history.pushState
// 用 safeOn：实测 IOA 的 jshost 钩子正是在注册 popstate 时抛 GETJSURL，
// 未捕获会中断模块求值，使 init() 永不执行（页面能打开但无任何数据请求）。
safeOn(window, 'popstate', (e) => {
  console.log('[nav] popstate:', e.state?.view, 'length:', history.length, 'current:', history.state?.view);
  // 离开管理面板时，移除 admin-view 样式（否则侧栏/顶栏会被隐藏）
  if (e.state?.view !== 'admin') document.body.classList.remove('admin-view');
  if (!e.state?.view) return;
  restoreView(e.state.view, e.state.data);
  updateNavArrows();
});
updateNavArrows();

// 应用初始化
let _initStarted = false; // 幂等：兜底重试不得与正常路径重复执行（否则接口重复请求）
async function init() {
  if (_initStarted) return;
  _initStarted = true;
  // 供 log-shim.js 的 boot-guard 判断 init 是否真的启动过。
  // 不能用 window.__state：它在 init() 之前就赋值了，无法反映 init 是否执行。
  window.__wmInitStarted = true;
  // 诊断日志：启动时的登录态快照（不打印 token 内容）
  console.log(`[init] 启动 user=${Auth.user?.username || '(null)'} id=${Auth.user?.id ?? '-'} token存在=${!!Auth.token} href=${location.pathname}`);

  // 先由服务端裁决登录态（Cookie 读不到，必须问服务端）。
  // 未登录时 api() 会跳登录页，这里直接返回，避免并发打出 8 个 401。
  try {
    await api('/auth/me');
  } catch {
    return;
  }

  // loadPlaylists 与不依赖歌单数据的操作并行执行
  const plPromise = loadPlaylists();
  restoreSession();
  loadHistory(); // 服务端加载最近播放历史（跨设备共享）
  // 加载头像 -> 同时设置 state.isAdmin / state.user；加载服务端偏好同步
  loadAvatar().then(() => {
    if (state.isAdmin) {
      $('adminTopBtn').style.display = '';
      $('adminTopBtn').onclick = () => {
        history.pushState({ view: 'admin' }, '', '/admin');
        import('./admin-panel.js').then(({ openAdminPanel }) => openAdminPanel());
      };
    }
  });
  loadPrefsFromServer();
  loadLikes();
  import('./ui.js').then(({ loadFavMids }) => loadFavMids().then(() => import('./ui.js').then(({ updateFavsCount }) => updateFavsCount())));
  import('./ui.js').then(({ loadDislikedSongs }) => loadDislikedSongs());

  // 歌单加载失败不阻断后续渲染（避免因 API 故障导致整个页面白屏）
  try { await plPromise; } catch (e) { console.error('[init] 歌单加载失败:', e.message); }

  // 检查是否在 /admin 路由
  if (location.pathname === '/admin') {
    import('./admin-panel.js').then(({ openAdminPanel }) => openAdminPanel())
      .catch(() => { $('main').innerHTML = '<div class="empty">管理面板加载失败，请刷新页面重试</div>'; });
    return;
  }

  try {
    const params = new URL(location.href).searchParams;
    const v = params.get('v');
    if (v) {
      try { restoreView(v, JSON.parse(params.get('d') || '{}')); } catch { openDiscover(); }
    } else {
      openDiscover();
    }
  } catch (e) {
    console.error('[init] 视图渲染失败:', e.message);
    $('main').innerHTML = '<div class="empty">加载失败，请刷新页面重试</div>';
  }
}

async function loadLikes() {
  const { likes } = await api('/stats/likes');
  state.likedMids = new Set(likes.map((l) => l.song_mid).filter(Boolean));
  import('./ui.js').then(({ updateLikesCount, updateAlbumCount, updateNpLikeBtn }) => { updateLikesCount(); updateAlbumCount(); updateNpLikeBtn(); });
}

// 初始化必须执行：即使本模块顶层某处抛错（企业安全客户端注入的钩子、
// 元素缺失等），也要保证数据加载链路被触发 —— 否则表现为「页面能打开但无任何数据」。
function boot() {
  // 登录页保护：部分浏览器（荣耀/百度内核）会在 login.html 上预取并执行首页的
  // app.js 及其 chunks。此时 init() 会渲染首页视图、覆盖掉登录表单，
  // 表现为「打开登录页却看到首页空数据、无法登录」。登录页一律交给 login.js。
  if (location.pathname === '/login.html' || location.pathname.endsWith('/login.html')) {
    console.warn('[main] 当前在登录页，跳过首页初始化');
    return;
  }
  init().catch((e) => {
    console.error('[init] 致命错误:', e.message);
    const main = document.getElementById('main');
    if (main) main.innerHTML = '<div class="empty">加载失败，请刷新页面重试</div>';
  });
}

boot();
