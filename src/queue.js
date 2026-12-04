// ---------------- 播放队列 + 历史抽屉 ----------------
import { $, esc, toast, fmtTotal } from './utils.js';
import { api } from './api.js';
import { state } from './state.js';

export let activeTab = 'queue';

const QD_TAB_KEY = 'wemusic_qd_tab'; // 记忆用户上次停留的抽屉 tab

// 打开抽屉时决定显示哪个 tab：用户主动选择过 → 记忆优先；否则智能默认（队列空 → 最近播放，有队列 → 播放队列）
function pickInitialTab() {
  const saved = localStorage.getItem(QD_TAB_KEY);
  if (saved === 'queue' || saved === 'history') return saved;
  return state.queue.length ? 'queue' : 'history';
}

// ---- 下一首播放 ----
export function enqueueNext(song) {
  const key = `${song.name}__${song.singer || ''}`;
  if (state.dislikedSongKeys && state.dislikedSongKeys.has(key)) {
    toast('这首歌已被标记为不喜欢，已跳过');
    return;
  }
  if (state.queueIndex >= 0) {
    state.queue.splice(state.queueIndex + 1, 0, song);
    toast(`「${song.name}」将下一首播放`);
  } else {
    state.queue.push(song);
    toast(`「${song.name}」已添加到播放队列`);
  }
  import('./player.js').then(({ saveSession }) => saveSession());
  renderActiveTab();
  pulseQueueBtn();
}

export function pulseQueueBtn() {
  const btn = $('queueBtn');
  if (!btn) return;
  btn.classList.add('pulse');
  setTimeout(() => btn.classList.remove('pulse'), 500);
}

let _histCache = null; // 缓存最近播放列表

// 短时间 MM-DD HH:mm：抽屉只有 320px 宽，完整日期会让摘要换行
function fmtShortTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// 更新 tab 数量徽标 + 当前列表摘要行
function updateCounts() {
  const qn = state.queue.length;
  const hn = _histCache ? _histCache.length : 0;
  const qc = $('qdQueueCount');
  const hc = $('qdHistCount');
  if (qc) {
    qc.textContent = String(qn);
    qc.classList.toggle('show', qn > 0);
  }
  if (hc) {
    hc.textContent = String(hn);
    hc.classList.toggle('show', hn > 0);
  }
  const meta = $('qdMeta');
  if (!meta) return;
  let text = '';
  if (activeTab === 'queue' && qn > 0) {
    const total = state.queue.reduce((a, s) => a + (Number(s.duration) || 0), 0);
    if (total > 0) text = `总时长约 ${fmtTotal(total)}`;
  } else if (activeTab === 'history' && hn > 0) {
    const latest = _histCache[0] && _histCache[0].last_at;
    if (hn >= 100) text = '仅显示最近 100 首';
    if (latest) text += `${text ? ' · ' : ''}最近一次播放 ${fmtShortTime(latest)}`;
  }
  meta.textContent = text;
  meta.classList.toggle('show', !!text);
}

export async function loadHistory() {
  try {
    const { history } = await api('/stats/history');
    _histCache = history;
  } catch { _histCache = []; }
  if ($('queueDrawer').classList.contains('show') && activeTab === 'history') renderHistory();
  else updateCounts();
}

export function pushPlayHistory(song) {
  if (!song || !song.name) return;
  // 写入本地缓存（服务端通过 play_logs 自动同步）
  if (!_histCache) _histCache = [];
  _histCache = _histCache.filter((x) => `${x.name}__${x.singer || ''}` !== `${song.name}__${song.singer || ''}`);
  _histCache.unshift({
    song_mid: song.song_mid, name: song.name, singer: song.singer,
    album: song.album, album_mid: song.album_mid, duration: song.duration,
    bvid: song.bvid, last_at: Date.now(),
  });
  _histCache = _histCache.slice(0, 100);
  if ($('queueDrawer').classList.contains('show') && activeTab === 'history') renderHistory();
  else updateCounts();
}

function setTab(t) {
  $('tabQueue').classList.toggle('active', t === 'queue');
  $('tabHistory').classList.toggle('active', t === 'history');
}

export function renderActiveTab() { activeTab === 'queue' ? renderQueue() : renderHistory(); }

export function renderQueue() {
  updateCounts();
  const list = $('qdList');
  if (!state.queue.length) { list.innerHTML = '<div class="empty">队列为空</div>'; return; }
  list.innerHTML = state.queue.map((s, i) => `
    <div class="qd-row ${i === state.queueIndex ? 'playing' : ''}" data-i="${i}">
      <div class="qd-ct">
        <div class="qd-name">${esc(s.name)}</div>
        <div class="qd-singer">${esc(s.singer || '')}</div>
      </div>
      <span class="qd-del" data-i="${i}" title="移出队列">✕</span>
    </div>`).join('');

  list.querySelectorAll('.qd-row').forEach((row) => {
    row.onclick = (e) => {
      if (e.target.classList.contains('qd-del')) return;
      state.queueIndex = Number(row.dataset.i);
      import('./player.js').then(({ playCurrent }) => playCurrent());
      renderQueue();
    };
  });
  list.querySelectorAll('.qd-del').forEach((el) => {
    el.onclick = (e) => { e.stopPropagation(); removeFromQueue(Number(el.dataset.i)); };
  });
}

export function removeFromQueue(i) {
  if (i < 0 || i >= state.queue.length) return;
  const removingCurrent = i === state.queueIndex;
  state.queue.splice(i, 1);
  if (i < state.queueIndex) {
    state.queueIndex--;
  } else if (removingCurrent) {
    if (state.queue.length === 0) {
      state.queueIndex = -1; state.current = null;
      import('./player.js').then(({ destroyVideo, setStatus }) => destroyVideo());
      $('npTitle').textContent = '未在播放';
      document.title = 'WeMusic · 个人音乐';
    } else {
      if (state.queueIndex >= state.queue.length) state.queueIndex = 0;
      import('./player.js').then(({ playCurrent }) => playCurrent());
    }
  }
  import('./player.js').then(({ saveSession }) => saveSession());
  renderActiveTab();
}

export function renderHistory() {
  updateCounts();
  const list = $('qdList');
  if (!_histCache || !_histCache.length) { list.innerHTML = '<div class="empty">还没有播放记录</div>'; return; }
  list.innerHTML = _histCache.map((s, i) => `
    <div class="qd-row" data-i="${i}">
      <div class="qd-ct">
        <div class="qd-name">${esc(s.name)}</div>
        <div class="qd-singer">${esc(s.singer || '')}</div>
      </div>
    </div>`).join('');

  list.querySelectorAll('.qd-row').forEach((row) => {
    row.onclick = (e) => {
      const song = _histCache[Number(row.dataset.i)];
      import('./player.js').then(({ playFromList }) => playFromList([{ ...song }], 0, null, null));
    };
  });
}

export function initQueue() {
  $('queueBtn').onclick = (e) => {
    e.stopPropagation();
    const d = $('queueDrawer');
    const show = d.classList.toggle('show');
    if (show) {
      activeTab = pickInitialTab();
      setTab(activeTab);
      renderActiveTab();
    }
  };
  $('qdClose').onclick = () => $('queueDrawer').classList.remove('show');
  // 点击侧边栏外部自动关闭
  document.addEventListener('click', (e) => {
    const d = $('queueDrawer');
    if (!d.classList.contains('show')) return;
    const btn = $('queueBtn');
    if (!d.contains(e.target) && !btn.contains(e.target)) {
      d.classList.remove('show');
    }
  });
  $('qdClear').onclick = () => {
    if (activeTab === 'queue') {
      state.queue = []; state.queueIndex = -1; state.current = null; state.history = [];
      import('./player.js').then(({ destroyVideo, saveSession, setStatus }) => {
        destroyVideo(); saveSession();
      });
      $('npTitle').textContent = '未在播放';
      $('npCoverWrap').classList.remove('show');
      document.title = 'WeMusic · 个人音乐';
      renderQueue(); toast('已清空播放队列');
    } else {
      _histCache = [];
      renderHistory(); toast('已清空播放历史（当前会话）');
    }
  };
  $('tabQueue').onclick = () => { activeTab = 'queue'; setTab('queue'); renderQueue(); localStorage.setItem(QD_TAB_KEY, 'queue'); };
  $('tabHistory').onclick = () => { activeTab = 'history'; setTab('history'); renderHistory(); localStorage.setItem(QD_TAB_KEY, 'history'); };
}
