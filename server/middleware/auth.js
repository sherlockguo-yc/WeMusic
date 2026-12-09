import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import db from '../db.js';
import { config } from '../config.js';

export const SESSION_COOKIE = 'wemusic_session';

/** token 的 sha256：sessions 表只存哈希，不存明文 */
export const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

export function signToken(payload) {
  // 默认 365 天，可通过环境变量 JWT_EXPIRES 调整（如 '1d' '24h' '365d'）
  // 注意：不要设超过 400d —— Chrome 会把 Cookie Max-Age 截到 400 天，
  // 导致 Cookie 先于 JWT 过期，表现为「提前掉线」。
  // 兜底：测试或精简配置（mock config）未提供 jwtExpires 时不能让签发直接 500
  const expiresIn = config.jwtExpires || '365d';
  // jwtid 必须带：JWT 的 iat/exp 是秒级精度，同一秒内对同一用户签发的两个 token
  // 会完全相同 → sessions.token_hash 唯一约束冲突 → 登录 500。
  return jwt.sign(payload, config.jwtSecret, {
    expiresIn,
    jwtid: crypto.randomBytes(16).toString('base64url'),
  });
}

// 滑动续期：剩余有效期不足一半时换发新 token
export function shouldRefreshToken(decoded, nowMs = Date.now()) {
  if (!decoded || !decoded.exp || !decoded.iat) return false;
  const ttlSec = decoded.exp - decoded.iat;
  if (ttlSec <= 0) return false;
  return decoded.exp - Math.floor(nowMs / 1000) < ttlSec / 2;
}

// 活跃时间更新节流（内存缓存，进程重启后重置）
const _activeThrottle = new Map(); // userId → lastWriteMs
const ACTIVE_THROTTLE_MS = 5 * 60 * 1000; // 5 分钟内不重复写库

/** 解析 Cookie 头中的指定名称（不引入额外依赖） */
function readCookie(req, name) {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(idx + 1).trim()); }
    catch { return part.slice(idx + 1).trim(); }
  }
  return null;
}

/**
 * 双轨取 token：优先 Cookie（浏览器自动附带，不依赖 JS 读存储），
 * 回退 Authorization: Bearer（兼容改造前已登录的旧客户端）。
 */
export function extractToken(req) {
  const fromCookie = readCookie(req, SESSION_COOKIE);
  if (fromCookie) return { token: fromCookie, via: 'cookie' };
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return { token: header.slice(7), via: 'bearer' };
  return { token: null, via: null };
}

/**
 * 当前请求是否走 HTTPS。
 * 注意：net-failover.js 会跳到 http://[v6]:5174 明文直连，
 * 若无条件加 Secure，直连链路的 Cookie 会被浏览器丢弃 → 无法认证。
 */
function isSecureRequest(req) {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  return typeof proto === 'string' && proto.split(',')[0].trim() === 'https';
}

/** 下发会话 Cookie（登录/注册/续期共用） */
export function setSessionCookie(req, res, token, maxAgeSec) {
  const attrs = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  // HTTPS 下才加 Secure，保证 IPv6 明文直连仍能带 Cookie
  if (isSecureRequest(req)) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function clearSessionCookie(req, res) {
  const attrs = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (isSecureRequest(req)) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

/** 写入会话行；返回 token 的过期时间（秒）供 Cookie Max-Age 使用 */
export function createSession(req, token) {
  const decoded = jwt.decode(token);
  const now = Date.now();
  const expiresAt = decoded?.exp ? decoded.exp * 1000 : now + 365 * 86400_000;
  const ua = String(req.headers['user-agent'] || '').slice(0, 200);
  const ip = req.headers['cf-connecting-ip'] || req.socket?.remoteAddress || null;
  // INSERT OR REPLACE：token_hash 唯一约束冲突时覆盖旧行，
  // 保证任何情况下登录都不会因会话写入失败而 500（签发侧已用 jwtid 保证唯一性）。
  db.prepare(
    `INSERT OR REPLACE INTO sessions (user_id, token_hash, device, user_agent, ip, created_at, expires_at, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(decoded.id, hashToken(token), '浏览器', ua, ip, now, expiresAt, now);
  return Math.max(0, Math.floor((expiresAt - now) / 1000));
}

/** 吊销单个 token 对应的会话（登出用） */
export function revokeSession(token) {
  if (!token) return 0;
  return db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token)).changes;
}

/** 清理过期会话行（低频调用，避免表无限增长） */
export function pruneExpiredSessions() {
  return db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now()).changes;
}

/**
 * 校验 token 并确认会话未被吊销。
 *
 * 用 jti 区分两类 token：
 *  - 无 jti：改造前签发的存量 token，sessions 表里没有对应行 → 放行，依赖 JWT 自身 exp
 *    （否则会把所有已登录设备强制踢下线）
 *  - 有 jti：改造后签发，必须能在 sessions 表找到有效行；找不到即视为已被吊销 → 401
 *    （保证登出/改密后的吊销真正生效）
 *
 * sessions 表不可用（极早期库）时降级为仅验 JWT，避免鉴权整体失效。
 */
function verifyAndCheckSession(token) {
  let decoded;
  try {
    decoded = jwt.verify(token, config.jwtSecret);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  try {
    const row = db.prepare('SELECT id, expires_at FROM sessions WHERE token_hash = ?').get(hashToken(token));
    if (row) {
      if (row.expires_at < Date.now()) return { ok: false, reason: 'expired' };
      return { ok: true, decoded, sessionId: row.id };
    }
    // 无会话行：带 jti 说明是改造后签发的，会话行缺失即已被吊销
    if (decoded.jti) return { ok: false, reason: 'revoked' };
    // 无 jti：改造前的存量 token，放行
    return { ok: true, decoded, sessionId: null };
  } catch {
    // sessions 表不可用时不让鉴权整体失效
    return { ok: true, decoded, sessionId: null };
  }
}

export function authRequired(req, res, next) {
  const { token, via } = extractToken(req);
  if (!token) {
    return res.status(401).json({ error: '未登录' });
  }
  const checked = verifyAndCheckSession(token);
  if (!checked.ok) {
    return res.status(401).json({ error: '登录已过期，请重新登录' });
  }
  const decoded = checked.decoded;

  req.user = { id: decoded.id, username: decoded.username };
  req.authVia = via;

  // 更新用户活跃时间（5 分钟内节流，避免每次请求都写库）
  const now = Date.now();
  const lastWrite = _activeThrottle.get(decoded.id) || 0;
  if (now - lastWrite >= ACTIVE_THROTTLE_MS) {
    _activeThrottle.set(decoded.id, now);
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now, decoded.id);
  }

  // 滑动续期：新 token 通过响应头（兼容旧前端）与 Cookie 双通道下发。
  // 签发失败不影响本次请求，前端继续用旧 token 直到过期。
  if (shouldRefreshToken(decoded, now)) {
    try {
      const fresh = signToken({ id: decoded.id, username: decoded.username });
      res.setHeader('X-New-Token', fresh);
      // Cookie 路径下同步刷新 Cookie 与会话行，避免 Cookie 与 JWT 生命周期脱节
      if (via === 'cookie') {
        const maxAgeSec = createSession(req, fresh);
        setSessionCookie(req, res, fresh, maxAgeSec);
        if (checked.sessionId) db.prepare('DELETE FROM sessions WHERE id = ?').run(checked.sessionId);
      }
    } catch { /* 忽略：下次请求还会尝试 */ }
  }

  next();
}

/**
 * CSRF 防护：Cookie 会被浏览器自动附带，因此写操作必须校验来源同源。
 * 与 SameSite=Lax 形成双保险（Lax 已挡住跨站 POST，这里防同站子域与异常 Referer）。
 */
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
export function csrfGuard(req, res, next) {
  if (!MUTATING_METHODS.has(req.method)) return next();
  // 只对走 Cookie 的请求校验；纯 Bearer 请求不依赖浏览器自动附带凭证
  const { via } = extractToken(req);
  if (via !== 'cookie') return next();

  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!host) return res.status(403).json({ error: '请求来源不受信任' });

  if (origin) {
    try {
      if (new URL(origin).host !== host) return res.status(403).json({ error: '请求来源不受信任' });
    } catch {
      return res.status(403).json({ error: '请求来源不受信任' });
    }
    return next();
  }

  // 无 Origin 时退回 Referer（部分内核会剥离 Origin）
  const referer = req.headers.referer;
  if (referer) {
    try {
      if (new URL(referer).host !== host) return res.status(403).json({ error: '请求来源不受信任' });
    } catch {
      return res.status(403).json({ error: '请求来源不受信任' });
    }
  }
  next();
}
