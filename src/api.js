// 简单的 API 封装 + 登录态管理
// 登录态主载体是服务端下发的 httpOnly Cookie（浏览器自动附带）；
// localStorage 仅作为兼容副本，供改造前已登录的旧客户端与 <audio> ?token= 使用。
const TOKEN_KEY = 'wemusic_token';
const USER_KEY = 'wemusic_user';

let _tokenCache = null; // 缓存 token，避免每次 API 调用读 localStorage

// localStorage 在部分环境（隐私模式、企业安全代理注入的隔离上下文）可能抛异常，
// 所有读写统一容错：存储不可用时退化为「仅 Cookie」模式，不让业务链路整体中断。
function lsGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function lsSet(key, val) {
  try { localStorage.setItem(key, val); return true; } catch { return false; }
}
function lsRemove(key) {
  try { localStorage.removeItem(key); } catch { /* 忽略 */ }
}

export const Auth = {
  get token() {
    if (_tokenCache === null) _tokenCache = lsGet(TOKEN_KEY);
    return _tokenCache;
  },
  get user() {
    try { return JSON.parse(lsGet(USER_KEY) || 'null'); }
    catch { lsRemove(USER_KEY); return null; }
  },
  save(token, user) {
    _tokenCache = token;
    lsSet(TOKEN_KEY, token);
    lsSet(USER_KEY, JSON.stringify(user));
  },
  clear() {
    _tokenCache = null;
    lsRemove(TOKEN_KEY);
    lsRemove(USER_KEY);
  },
};

const FETCH_TIMEOUT_MS = 8000; // 弱网（蜂窝→CF 国际链路）下 fetch 会永久挂起，必须主动超时
const RETRY_DELAY_MS = 1200;

// 解析 JWT 的 exp（毫秒）；失败返回 0。只用于比较新旧 token，不做签名校验。
function jwtExpMs(token) {
  try {
    const payload = String(token).split('.')[1];
    if (!payload) return 0;
    const padded = payload.replace(/-/g, '+').replace(/_/g, '/')
      .padEnd(Math.ceil(payload.length / 4) * 4, '=');
    const json = JSON.parse(atob(padded));
    return Number(json.exp) * 1000 || 0;
  } catch {
    return 0;
  }
}

// 服务端在 token 剩余不足一半时通过响应头换发新 token。
// SW 可能重放带旧 X-New-Token 的缓存响应，因此只接受过期时间更晚的。
function adoptRefreshedToken(res) {
  const fresh = res.headers.get('X-New-Token');
  if (!fresh) return;
  if (jwtExpMs(fresh) > jwtExpMs(Auth.token)) Auth.save(fresh, Auth.user);
}

export async function api(path, { method = 'GET', body, auth = true } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  // Bearer 头保留用于兼容改造前已登录的旧客户端；
  // 新会话走 httpOnly Cookie，由 credentials: 'same-origin' 让浏览器自动附带。
  if (auth && Auth.token) headers.Authorization = `Bearer ${Auth.token}`;
  const attempts = method === 'GET' ? 2 : 1; // 读操作幂等，超时自动重试一次
  for (let i = 0; i < attempts; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(`/api${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
        credentials: 'same-origin',
      });
    } catch (err) {
      clearTimeout(timer);
      // 网络失败/超时：GET 再试一次（弱网链路质量波动大），写操作直接抛出
      if (i < attempts - 1) {
        console.warn(`[api] ${method} ${path} 第${i + 1}次失败(${err.name})，${RETRY_DELAY_MS}ms 后重试`);
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        continue;
      }
      throw err;
    }
    clearTimeout(timer);
    adoptRefreshedToken(res);
    let data = null;
    try { data = await res.json(); } catch { /* ignore */ }
    if (res.status === 401) {
      console.warn(`[api] 401: ${method} ${path} token存在=${!!Auth.token} 响应=${data?.error || '(无body)'}`);
      // Cookie 与 Bearer 双轨：任一失效都应重新登录。
      // 清掉本地副本（服务端会话可能已吊销），随后跳登录页由服务端重新裁决。
      Auth.clear();
      if (!location.pathname.endsWith('login.html')) {
        try { sessionStorage.setItem('wemusic_redirect', location.href); } catch { /* 存储不可用时放弃恢复跳转 */ }
        location.href = '/login.html';
      }
      throw new Error((data && data.error) || '登录已过期，请重新登录');
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || `请求失败 (${res.status})`);
      // 透出状态码与服务端业务码：调用方需要区分「稿件永久不可播（换源）」与「网络/风控失败（重试）」
      err.status = res.status;
      if (data && data.code) err.code = data.code;
      throw err;
    }
    return data;
  }
}
