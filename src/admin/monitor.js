// 系统监控 Tab — 每 30 秒自动刷新
import { api } from '../api.js';
import { esc } from '../utils.js';

let refreshTimer = null;
let lastOkAt = 0; // 最近一次成功刷新的时间戳，失败时用它提示数据已过期

// 返回一个 cleanup 函数供 admin-panel 在 Tab 切换时调用
export async function renderMonitor(container) {
  if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
  lastOkAt = 0;
  await loadMonitor(container);
  refreshTimer = setInterval(() => loadMonitor(container), 30000);
  return () => {
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
  };
}

// 状态行：成功时显示上次更新时间，失败时显示错误 + 上次成功时间。
// 不加的话，后续轮询失败时卡片会静默冻结在旧值，用户看不出数据已停更。
function setStatus(container, text, isError) {
  const el = container.querySelector('#monStatus');
  if (!el) return;
  el.textContent = text;
  el.style.color = isError ? 'var(--danger)' : 'var(--text-dim)';
}

function fmtClock(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

async function loadMonitor(container) {
  // 首次全量渲染，后续只更新数值
  const isFirst = !container.querySelector('.admin-cards');

  try {
    // 路径不能含 /health：CF Tunnel ingress 的 /health→9001(webhook) 规则会劫持该请求
    // cache:false —— api.js 的 GET 缓存默认 fresh 60s，会让 30 秒轮询在 60s 内命中缓存而不发请求
    const health = await api('/admin/monitor', { cache: false });
    if (isFirst) {
      container.innerHTML = `
        <div class="admin-section">
          <h2 class="admin-section-title">系统监控 <span style="font-size:calc(var(--font-size)*0.75);color:var(--text-dim);font-weight:400">每 30 秒自动刷新</span><span id="monStatus" style="font-size:calc(var(--font-size)*0.75);color:var(--text-dim);font-weight:400;margin-left:calc(var(--font-size)*0.5)"></span></h2>
          <div class="admin-cards">
            <div class="admin-card"><div class="admin-card-value" id="monUptime">${health.uptime}s</div><div class="admin-card-label">运行时间</div></div>
            <div class="admin-card"><div class="admin-card-value" id="monUsers">${health.userCount}</div><div class="admin-card-label">用户数</div></div>
            <div class="admin-card"><div class="admin-card-value" id="monPlays">${health.playCount}</div><div class="admin-card-label">播放记录</div></div>
            <div class="admin-card"><div class="admin-card-value" id="monDbSize">${health.dbSize}</div><div class="admin-card-label">数据库大小</div></div>
            <div class="admin-card"><div class="admin-card-value">${health.nodeVersion}</div><div class="admin-card-label">Node.js</div></div>
          </div>
          <div class="admin-config-group" style="margin-top:20px">
            <h3>内存使用</h3>
            <div class="admin-mem-bars">
              <div class="admin-mem-item">
                <span>堆使用</span>
                <div class="admin-mem-bar-bg"><div class="admin-mem-bar" id="monHeapBar" style="width:${parseFloat(health.memory.heapUsed) / parseFloat(health.memory.heapTotal) * 100}%"></div></div>
                <span id="monHeap">${health.memory.heapUsed} / ${health.memory.heapTotal}</span>
              </div>
              <div class="admin-mem-item">
                <span>物理内存</span>
                <div class="admin-mem-bar-bg"><div class="admin-mem-bar mem-rss"></div></div>
                <span id="monRss">${health.memory.rss}</span>
              </div>
            </div>
          </div>
        </div>
      `;
    } else {
      // 增量更新
      const u = document.getElementById('monUptime'); if (u) u.textContent = health.uptime + 's';
      const us = document.getElementById('monUsers'); if (us) us.textContent = health.userCount;
      const pl = document.getElementById('monPlays'); if (pl) pl.textContent = health.playCount;
      const db = document.getElementById('monDbSize'); if (db) db.textContent = health.dbSize;
      const hb = document.getElementById('monHeapBar'); if (hb) hb.style.width = parseFloat(health.memory.heapUsed) / parseFloat(health.memory.heapTotal) * 100 + '%';
      const h = document.getElementById('monHeap'); if (h) h.textContent = health.memory.heapUsed + ' / ' + health.memory.heapTotal;
      const r = document.getElementById('monRss'); if (r) r.textContent = health.memory.rss;
    }
    lastOkAt = Date.now();
    setStatus(container, `上次更新 ${fmtClock(lastOkAt)}`, false);
  } catch (e) {
    if (isFirst) {
      container.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
    } else {
      // 保留已渲染的卡片，只在状态行提示失败，避免静默冻结
      setStatus(container, `更新失败：${e.message}` + (lastOkAt ? `（上次成功 ${fmtClock(lastOkAt)}）` : ''), true);
    }
  }
}
