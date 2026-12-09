/**
 * JWT 认证中间件单元测试
 *
 * 注：以下实现为 server/middleware/auth.js 的内联副本（避免引入 db 依赖），
 * 改动服务端鉴权逻辑时必须同步这里，否则测试无法反映真实行为。
 */
import { describe, it, expect } from 'vitest';

// Setup env before importing
process.env.JWT_SECRET = 'test-jwt-secret';

import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';

// 直接内联测试 JWT 逻辑，避免复杂的 mock
function signToken(payload) {
  const expiresIn = process.env.JWT_EXPIRES || '365d';
  return jwt.sign(payload, process.env.JWT_SECRET || 'test', { expiresIn });
}

const SESSION_COOKIE = 'wemusic_session';
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

/** 与服务端一致的 Cookie 解析 */
function readCookie(req, name) {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() !== name) continue;
    return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

/** 与服务端一致的双轨取 token：Cookie 优先，回退 Bearer */
function extractToken(req) {
  const fromCookie = readCookie(req, SESSION_COOKIE);
  if (fromCookie) return { token: fromCookie, via: 'cookie' };
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return { token: header.slice(7), via: 'bearer' };
  return { token: null, via: null };
}

/** 模拟 sessions 表查询结果 */
function authRequired(req, res, next, { sessionRow = undefined } = {}) {
  const { token } = extractToken(req);
  if (!token) return res.status(401).json({ error: '未登录' });
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET || 'test');
  } catch {
    return res.status(401).json({ error: '登录已过期，请重新登录' });
  }
  // sessionRow === null 表示会话已被吊销/过期
  if (sessionRow === null) {
    return res.status(401).json({ error: '登录已过期，请重新登录' });
  }
  req.user = decoded;
  next();
}

describe('signToken', () => {
  it('应返回非空字符串', () => {
    const token = signToken({ id: 1, username: 'test' });
    expect(token).toBeTruthy();
    expect(typeof token).toBe('string');
    expect(token.split('.')).toHaveLength(3); // JWT 三段式
  });

  it('不同 payload 产生不同 token', () => {
    const t1 = signToken({ id: 1, username: 'alice' });
    const t2 = signToken({ id: 2, username: 'bob' });
    expect(t1).not.toBe(t2);
  });
});

describe('shouldRefreshToken', () => {
  // 与 server/middleware/auth.js 保持一致的内联副本
  function shouldRefreshToken(decoded, nowMs = Date.now()) {
    if (!decoded || !decoded.exp || !decoded.iat) return false;
    const ttlSec = decoded.exp - decoded.iat;
    if (ttlSec <= 0) return false;
    return decoded.exp - Math.floor(nowMs / 1000) < ttlSec / 2;
  }

  const iat = 1_700_000_000;
  const ttl = 30 * 24 * 3600;

  it('剩余 60% 时不续期', () => {
    expect(shouldRefreshToken({ iat, exp: iat + ttl }, (iat + ttl * 0.4) * 1000)).toBe(false);
  });

  it('剩余 40% 时续期', () => {
    expect(shouldRefreshToken({ iat, exp: iat + ttl }, (iat + ttl * 0.6) * 1000)).toBe(true);
  });

  it('缺少 iat/exp 时不续期', () => {
    expect(shouldRefreshToken({})).toBe(false);
    expect(shouldRefreshToken(null)).toBe(false);
  });
});

describe('authRequired 中间件', () => {
  function mockReq(authHeader) {
    return {
      headers: { authorization: authHeader || '' },
      user: null,
    };
  }

  it('无 Authorization 头 → 401', () => {
    const req = mockReq('');
    const res = { status: (code) => ({ json: (data) => ({ code, data }) }) };
    const next = () => { throw new Error('should not call next'); };
    const result = authRequired(req, res, next);
    expect(result.code).toBe(401);
  });

  it('无效 token → 401', () => {
    const req = mockReq('Bearer invalid.token.here');
    const res = { status: (code) => ({ json: (data) => ({ code, data }) }) };
    const result = authRequired(req, res, () => {});
    expect(result.code).toBe(401);
  });

  it('有效 token → 调用 next 且设置 req.user', () => {
    const token = signToken({ id: 42, username: 'testuser' });
    const req = mockReq(`Bearer ${token}`);
    const res = {};
    let called = false;
    authRequired(req, res, () => { called = true; });
    expect(called).toBe(true);
    expect(req.user.id).toBe(42);
    expect(req.user.username).toBe('testuser');
  });

  it('错误的 Bearer 格式 → 401', () => {
    const req = mockReq('Basic xyz');
    const res = { status: (code) => ({ json: (data) => ({ code, data }) }) };
    const result = authRequired(req, res, () => {});
    expect(result.code).toBe(401);
  });
});

describe('Cookie 会话双轨鉴权', () => {
  const token = () => signToken({ id: 7, username: 'cookieuser' });
  const mkRes = () => ({ status: (code) => ({ json: (data) => ({ code, data }) }) });

  it('Cookie 中的 token 可通过认证（无需 Authorization 头）', () => {
    const t = token();
    const req = { headers: { cookie: `${SESSION_COOKIE}=${t}` }, user: null };
    let called = false;
    authRequired(req, mkRes(), () => { called = true; });
    expect(called).toBe(true);
    expect(req.user.id).toBe(7);
  });

  it('Cookie 优先于 Authorization 头', () => {
    const cookieTok = token();
    const headerTok = signToken({ id: 99, username: 'headeruser' });
    const req = {
      headers: { cookie: `${SESSION_COOKIE}=${cookieTok}`, authorization: `Bearer ${headerTok}` },
      user: null,
    };
    authRequired(req, mkRes(), () => {});
    expect(req.user.id).toBe(7); // 取 Cookie 的身份
  });

  it('多个 Cookie 并存时能正确取到目标 Cookie', () => {
    const t = token();
    const req = {
      headers: { cookie: `other=abc; ${SESSION_COOKIE}=${t}; another=def` },
      user: null,
    };
    let called = false;
    authRequired(req, mkRes(), () => { called = true; });
    expect(called).toBe(true);
  });

  it('Cookie 中的无效 token → 401（不回退到 Bearer）', () => {
    const req = {
      headers: { cookie: `${SESSION_COOKIE}=bad.token.value`, authorization: `Bearer ${token()}` },
      user: null,
    };
    const result = authRequired(req, mkRes(), () => {});
    expect(result.code).toBe(401);
  });

  it('会话被吊销（sessions 表无有效行）→ 401', () => {
    const t = token();
    const req = { headers: { cookie: `${SESSION_COOKIE}=${t}` }, user: null };
    const result = authRequired(req, mkRes(), () => {}, { sessionRow: null });
    expect(result.code).toBe(401);
  });

  it('token 哈希稳定且不等于明文（数据库不存明文）', () => {
    const t = token();
    expect(hashToken(t)).toBe(hashToken(t));
    expect(hashToken(t)).not.toBe(t);
    expect(hashToken(t)).toHaveLength(64);
  });
});

describe('CSRF 来源校验（Cookie 会话写操作）', () => {
  const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

  function csrfGuard(req, res, next) {
    if (!MUTATING.has(req.method)) return next();
    const { via } = extractToken(req);
    if (via !== 'cookie') return next();
    const host = req.headers.host;
    if (!host) return res.status(403).json({ error: '请求来源不受信任' });
    const origin = req.headers.origin;
    if (origin) {
      try {
        if (new URL(origin).host !== host) return res.status(403).json({ error: '请求来源不受信任' });
      } catch {
        return res.status(403).json({ error: '请求来源不受信任' });
      }
      return next();
    }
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

  const cookieReq = (extra = {}) => ({
    method: 'POST',
    headers: { host: 'wemusic.example.com', cookie: `${SESSION_COOKIE}=x`, ...extra },
  });
  const mkRes = () => ({ status: (code) => ({ json: (data) => ({ code, data }) }) });

  it('同源 Origin → 放行', () => {
    let called = false;
    csrfGuard(cookieReq({ origin: 'https://wemusic.example.com' }), mkRes(), () => { called = true; });
    expect(called).toBe(true);
  });

  it('跨站 Origin → 403', () => {
    const result = csrfGuard(cookieReq({ origin: 'https://evil.example.com' }), mkRes(), () => {});
    expect(result.code).toBe(403);
  });

  it('无 Origin 但 Referer 跨站 → 403', () => {
    const result = csrfGuard(cookieReq({ referer: 'https://evil.example.com/x' }), mkRes(), () => {});
    expect(result.code).toBe(403);
  });

  it('无 Origin 无 Referer → 放行（部分内核剥离 Origin，不能误伤）', () => {
    let called = false;
    csrfGuard(cookieReq(), mkRes(), () => { called = true; });
    expect(called).toBe(true);
  });

  it('GET 请求不校验（读操作无 CSRF 风险）', () => {
    let called = false;
    const req = { method: 'GET', headers: { host: 'h', cookie: `${SESSION_COOKIE}=x`, origin: 'https://evil.com' } };
    csrfGuard(req, mkRes(), () => { called = true; });
    expect(called).toBe(true);
  });

  it('纯 Bearer 请求不校验来源（不依赖浏览器自动附带凭证）', () => {
    let called = false;
    const req = { method: 'POST', headers: { host: 'h', authorization: 'Bearer t', origin: 'https://evil.com' } };
    csrfGuard(req, mkRes(), () => { called = true; });
    expect(called).toBe(true);
  });
});
