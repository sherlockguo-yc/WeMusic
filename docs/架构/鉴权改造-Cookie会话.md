# 鉴权改造：localStorage Bearer → Cookie 会话（双轨）

## 一、背景与根因

### 现象

- WeFood 手机端正常，WeMusic 手机端「能打开页面，但无任何数据」。
- 换一台老手机 WeMusic 正常；当前手机装了 IOA（腾讯 OA）后稳定复现。

### 已证实的根因（非网络问题）

网络完全正常。手机请求全部到达 N150：`/api/ping` 200、所有 `chunks/*.js` 200、`/api/*` 401。

服务端日志（`/tmp/wemusic.log`）显示该手机（`SM-G9730`）**从未认证成功过一次**：8 个业务接口全为 `401 user=-`。

前端上报日志给出直接原因：

```
[init] 启动 user=(null) id=- token存在=false href=/
[api] 401: GET /playlists token存在=false 响应=未登录
```

`token存在=false` —— localStorage 里没有 token。历史上唯一一次成功登录是 12-01 的另一台手机（`PTP-AN00`），该手机 `token写入验证: 存在=true 长度=171`。

### 缺陷 1（主因）：`public/login.html:120` 无条件清除登录态

```html
<script>localStorage.removeItem("wemusic_token");localStorage.removeItem("wemusic_user")</script>
```

该行在 `login.js` 模块**之前**同步执行，无条件清空登录态。后果：

1. `src/login-entry.js:7` 的「已登录自动跳回」成为**死代码** —— token 在模块加载前已被清空，`if (Auth.token)` 恒为假。
2. 形成登录死循环：main.js 发现无 token → 跳 `login.html` → 该脚本清 token → 用户登录成功写回 → 任何一次再落到 `login.html`（401 跳转、书签、刷新）token 又被清。

**实测验证**（Playwright，真实线上站点）：预置 token 后重载 `login.html`，`token存在: true → false`，页面停留在 `login.html` 未跳回。

### 缺陷 2（放大器）：登录态载体对导航中断敏感

WeMusic 把登录态放在 `localStorage`，靠 JS 读取后手工附加 `Authorization: Bearer`。这要求「JS 成功执行 + 存储可读 + 导航不被打断」三者同时成立。

IOA 注入的钩子会在 `addEventListener` 上抛错（日志抓到 `[jshost] window.onpopstate ... Error: GETJSURL`，堆栈 `addEL_hook → trap.addEventListener`）。反事实验证表明：该钩子本身**不阻断**登录按钮（模拟抛错后点击仍正常发出请求），但它会让 `location.href` 跳转更容易中断或重复触发，从而更频繁地落到 `login.html`，把缺陷 1 放大成稳定复现。

### 为什么 WeFood 不受影响

| | WeFood | WeMusic（改造前） |
|---|---|---|
| 会话载体 | `httpOnly` Cookie + 服务端 `sessions` 表 | `localStorage` + `Authorization: Bearer` |
| 浏览器行为 | 每次请求**自动**附带，不依赖 JS | 必须 JS 读取存储后手工加头 |
| 登录页行为 | 无清除脚本 | 无条件 `removeItem` |
| 抗导航中断 | 强（Cookie 由浏览器托管） | 弱（任一环节断裂即丢登录态） |

## 二、目标

1. 登录态由 `httpOnly` Cookie 承载，浏览器自动附带，不依赖 JS 读写存储。
2. 消除 `login.html` 无条件清 token 的缺陷，恢复「已登录自动跳回」。
3. **平滑迁移**：现有已登录设备（localStorage Bearer）继续可用，不强制全员重新登录。
4. 支持服务端主动吊销会话（登出、改密、管理员踢人）。

## 三、方案：Cookie + Bearer 双轨

### 3.1 数据流

```
登录/注册
  POST /api/auth/login
    → 服务端签 JWT
    → 写入 sessions 表（token_hash、user_id、expires_at、device、ua、ip）
    → Set-Cookie: wemusic_session=<token>; HttpOnly; SameSite=Lax; Path=/
    → 响应体仍返回 { token, user }   ← 兼容旧前端
  前端仍写 localStorage（兼容期保留）

业务请求
  GET /api/playlists
    → authRequired 先读 Cookie，再回退 Authorization: Bearer
    → 命中任一即通过

登出
  POST /api/auth/logout
    → 删除 sessions 行 + Clear-Cookie
    → 前端清 localStorage
```

### 3.2 `sessions` 表

```sql
CREATE TABLE IF NOT EXISTS sessions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,   -- sha256(token)，不存明文
  device     TEXT,
  user_agent TEXT,
  ip         TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
```

> 存 `token_hash` 而非明文：数据库泄露时无法反推出可用 token。与 WeFood `digest(token)` 一致。

### 3.3 `authRequired` 双轨读取

```
1. Cookie 中的 wemusic_session  → 验证 JWT → 查 sessions 表确认未吊销
2. Authorization: Bearer       → 同上
3. 都无 → 401
```

两条路径共用同一套 JWT 验证与 `sessions` 校验，保证吊销语义一致。

### 3.4 CSRF 防护

Cookie 自动附带会引入 CSRF 风险。防护措施：

1. **`SameSite=Lax`**：跨站 POST 不带 Cookie，挡住绝大多数 CSRF。
2. **写操作 Origin 校验**：对 `POST/PUT/DELETE/PATCH`，校验 `Origin`（或 `Referer`）与当前 host 同源，否则 403。
3. 前端写操作附带 `X-Requested-With: fetch` 供服务端二次确认。

> 说明：不用 CSRF token 是因为本项目是纯同源 SPA，`SameSite=Lax` + Origin 校验已足够，且省去 token 刷新与跨页传递的复杂度。若后续开放跨域调用，再补 token。

### 3.5 Cookie 属性

| 属性 | 值 | 理由 |
|---|---|---|
| `HttpOnly` | 是 | JS 读不到，XSS 无法窃取 |
| `Secure` | 按请求协议 | HTTPS 下加；IPv6 直连是 `http://[v6]:5174`，不能强制 Secure，否则直连链路丢 Cookie |
| `SameSite` | `Lax` | 防 CSRF，同时保证同站导航携带 |
| `Path` | `/` | 全站生效 |
| `Max-Age` | 与 JWT `exp` 一致（默认 365 天） | 会话与令牌同生命周期 |

> **关键约束**：`net-failover.js` 会跳到 `http://[v6]:5174`（明文 HTTP）。`Secure` 必须按 `req.secure` / `X-Forwarded-Proto` 动态判定，否则 IPv6 直连链路会因 Cookie 被浏览器丢弃而无法认证。

### 3.6 滑动续期

沿用现有 `shouldRefreshToken`（剩余不足一半时换发）。双轨下同时：
- 通过 `X-New-Token` 响应头给旧前端（保持兼容）
- 通过 `Set-Cookie` 刷新 Cookie

> 续期阈值随 TTL 按比例变化：TTL=365d 时，token 用满约 182 天后的首次请求即换发新 token。
> 即「每 182 天内访问一次就永不重新登录；连续 365 天不访问才会掉线」。

### 3.7 登出

新增 `POST /api/auth/logout`：删 `sessions` 行 + `Clear-Cookie`。前端 `settings.js:1597` 改为调用该接口后再清本地存储。

## 四、前端改造

| 文件 | 改动 |
|---|---|
| `public/login.html:120` | **删除**无条件 `removeItem` 脚本 |
| `src/api.js` | `fetch` 加 `credentials: 'same-origin'`；`Auth` 保留 localStorage 作为兼容副本；401 不再盲目清空后跳转（先尝试 Cookie 路径） |
| `src/login-entry.js` | 恢复「已登录自动跳回」；保留 `#mig=` hash 迁移（IOA/华为内核跨页读存储异常兜底） |
| `src/main.js:32` | 登录拦截不再仅凭 `!Auth.token` 判定，改为请求 `/api/auth/me` 由服务端裁决 |
| `src/report.js:301`、`src/settings.js:1584`、`src/admin/migration.js:139,167` | 裸 `fetch` 补 `credentials: 'same-origin'` |
| `public/js/log-shim.js` | 上报带 `credentials: 'same-origin'` |
| `src/player.js:1192,1576` | `<audio>` 无法带头，保留 `?token=` 查询参数；Cookie 会自动附带，二者并存 |

## 五、迁移与回滚

### 迁移

- **无需数据迁移**：`sessions` 表 `CREATE TABLE IF NOT EXISTS`，启动即建。
- **旧客户端不受影响**：响应体仍返回 `token`，`authRequired` 仍认 `Authorization: Bearer`。已登录设备无需重新登录。
- 新登录同时建立 Cookie 与 localStorage 双份。

### 回滚

- 回滚到旧版前端：Cookie 会被忽略，`Authorization: Bearer` 仍工作。
- 彻底回滚服务端：删除 `sessions` 表与 Cookie 分支即可，JWT 逻辑未改动。

## 六、风险点

| 风险 | 等级 | 应对 |
|---|---|---|
| `Secure` 判定错误导致 IPv6 直连丢 Cookie | 高 | 按 `req.secure` / `X-Forwarded-Proto` 动态判定；直连链路显式测试 |
| SW 缓存导致 401 响应被缓存 | 中 | `sw.js` 的 API 分支已是 Network Only；Cookie 请求不缓存；补 `Cache-Control: no-store` |
| Origin 校验误伤 IPv6 直连 | 中 | 校验用 `req.headers.host` 与 Origin 的 host 比对，而非写死域名 |
| 双轨下吊销语义不一致 | 中 | 两条路径共用同一套 `sessions` 校验 |
| 现有 3 个 icon 文件在工作区处于已删除状态 | 低 | 属无关改动，本次不动 |

## 七、验证清单

1. 单元测试：Cookie 路径通过、Bearer 路径通过、无凭证 401、吊销后 401、Origin 校验。
2. `vite build` 通过，`vitest run` 通过。
3. Playwright 真实站点验证：登录 → 刷新 → 仍登录（Cookie 生效）；登出 → 刷新 → 需重新登录。
4. 确认 `login.html` 不再清除已存在的 token。
