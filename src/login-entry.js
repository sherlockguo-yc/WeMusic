import { safeOn } from './utils.js';
// 登录页入口
// 注：全量日志持久化的 console monkey-patch 由 public/js/log-shim.js（经典
// <script>，在 login.html 中于本模块之前加载）完成，此处不需要再 import。
import { Auth, api } from './api.js';

// 已登录时：检查是否有保存的跳转 URL，恢复原来的页面。
// 登录态主载体是 httpOnly Cookie（JS 读不到），因此必须问服务端，
// 不能仅凭 localStorage 判定 —— 改造前 login.html 无条件清 token 让这段成了死代码。
(async function () {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (!res.ok) return; // 未登录：继续渲染登录表单
  } catch { return; } // 网络异常：让用户手动登录

  const redirect = (() => { try { return sessionStorage.getItem('wemusic_redirect'); } catch { return null; } })();
  if (redirect) {
    try { sessionStorage.removeItem('wemusic_redirect'); } catch { /* 忽略 */ }
    try {
      const url = new URL(redirect, location.origin);
      // 安全校验：跳转 URL 必须同源
      if (url.origin === location.origin) {
        location.href = url.pathname + url.search + url.hash;
      } else {
        location.href = '/';
      }
    } catch { location.href = '/'; }
  } else {
    location.href = '/';
  }
})();

let mode = 'login';

const $ = (id) => document.getElementById(id);
const usernameEl = $('username');
const passwordEl = $('password');
const confirmEl  = $('confirm');
const submitBtn  = $('submitBtn');
const msgEl      = $('msg');
const formSub    = $('formSub');
const switchHint = $('switchHint');
const switchLink = $('switchLink');
const confirmField = $('confirmField');
const strengthBar  = $('strengthBar');

function render() {
  const isReg = mode === 'register';
  submitBtn.textContent = isReg ? '注册' : '登录';
  formSub.textContent   = isReg ? '创建你的个人音乐账户' : '登录你的个人音乐空间';
  switchHint.textContent = isReg ? '已有账号？' : '还没有账号？';
  switchLink.textContent = isReg ? '去登录' : '立即注册';
  confirmField.classList.toggle('show', isReg);
  passwordEl.setAttribute('autocomplete', isReg ? 'new-password' : 'current-password');
  msgEl.textContent = '';
  msgEl.className = 'msg';
  updateStrength('');
}

switchLink.onclick = () => { mode = mode === 'login' ? 'register' : 'login'; render(); };

function updateStrength(pwd) {
  if (!pwd) { strengthBar.style.width = '0'; return; }
  let score = 0;
  if (pwd.length >= 8) score++;
  if (/[A-Z]/.test(pwd)) score++;
  if (/[0-9]/.test(pwd)) score++;
  if (/[^A-Za-z0-9]/.test(pwd)) score++;
  strengthBar.style.width = ['0', '30%', '55%', '75%', '100%'][score];
  strengthBar.style.background = ['', '#e0556a', '#e08050', '#d4a017', '#2ab758'][score];
}
safeOn(passwordEl, 'input', () => { if (mode === 'register') updateStrength(passwordEl.value); });

async function submit() {
  const username = usernameEl.value.trim();
  const password = passwordEl.value;
  if (!username || !password) { show('请输入用户名和密码', 'error'); return; }
  if (mode === 'register') {
    if (password.length < 8) { show('密码至少 8 位', 'error'); return; }
    if (confirmEl.value && confirmEl.value !== password) {
      show('两次输入的密码不一致', 'error'); confirmEl.value = ''; confirmEl.focus(); return;
    }
  }
  submitBtn.disabled = true;
  try {
    // 登录成功后服务端已下发 httpOnly Cookie，后续请求浏览器自动附带。
    const data = await api(`/auth/${mode}`, { method: 'POST', body: { username, password }, auth: false });
    console.log(`[login] ${mode === 'login' ? '登录' : '注册'}成功 user=${data.user?.username} id=${data.user?.id}`);
    // localStorage 仅作兼容副本（<audio> ?token= 与旧客户端），写入失败不影响 Cookie 会话。
    Auth.save(data.token, data.user);
    console.log(`[login] token写入验证: 存在=${!!Auth.token} 长度=${(Auth.token || '').length}（Cookie 会话为主载体）`);
    // 华为浏览器内核存在跨页面 localStorage 读取异常（jshost GETJSURL），
    // 保留 hash 迁移作为兜底：Cookie 正常时它只是冗余，Cookie 异常时仍能恢复登录态。
    const mig = '#mig=' + encodeURIComponent(JSON.stringify({ token: data.token, user: JSON.stringify(data.user) }));
    // 登录成功后恢复到之前保存的页面（如分享链接、搜索结果等）
    const redirect = (() => { try { return sessionStorage.getItem('wemusic_redirect'); } catch { return null; } })();
    if (redirect) {
      try { sessionStorage.removeItem('wemusic_redirect'); } catch { /* 忽略 */ }
      try {
        const url = new URL(redirect, location.origin);
        if (url.origin === location.origin) {
          location.href = url.pathname + url.search + mig;
          return;
        }
      } catch { /* fall through to default redirect */ }
    }
    location.href = '/' + mig;
  } catch (e) {
    console.warn(`[login] ${mode === 'login' ? '登录' : '注册'}失败 user=${username} 原因=${e.message}`);
    show(e.message, 'error');
    passwordEl.value = ''; if (confirmEl) confirmEl.value = '';
    updateStrength(''); passwordEl.focus();
  } finally { submitBtn.disabled = false; }
}

function show(msg, type = '') { msgEl.textContent = msg; msgEl.className = 'msg' + (type ? ' ' + type : ''); }

submitBtn.onclick = submit;
safeOn(passwordEl, 'keydown', (e) => {
  if (e.key === 'Enter') { if (mode === 'register' && !confirmEl.value) { confirmEl.focus(); return; } submit(); }
});
safeOn(usernameEl, 'keydown', (e) => { if (e.key === 'Enter') passwordEl.focus(); });
if (confirmEl) safeOn(confirmEl, 'keydown', (e) => { if (e.key === 'Enter') submit(); });

render();
