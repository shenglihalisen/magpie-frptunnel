# MAGPIE FRP TUNNEL DASHBOARD — 技术方案 v1

> 状态：已实施（v1，2026-12-19）  ·  2026-12-19
> 前置：`MAGPIE-FRP-PLUGIN.md`（v4.1，frptunnel 内置插件本体）

## 0. 一句话

把现在这张「状态一行 + 一堆 raw JSON」的 frptunnel 设置页，升级成一张**专业 Dashboard**：信息架构、卡片布局、密钥/调用/模型视图全部按 magpie 主网关的 Gateway 页来「移植」——但数据与权限只限于 frptunnel 自己的专用 API 网关（`127.0.0.1:<localPort>`）。

---

## 1. 背景与问题

| 现状 | 用户要的 |
|---|---|
| `frptunnel.js` 只有一个 `#frtStatus` 文本、一个文件选择器和几个按钮 | 打开就是一张 dashboard：KPI、趋势图、隧道表、密钥卡片、最近调用 |
| 状态/JSON 是 `JSON.stringify` 原样输出 | 卡片化、图标化、进度条、状态点、分栏 |
| 只有「能改配置」 | 既能改，也能**看**：谁在用、用了多少 token、多少钱、成功率、时延 |
| 主网关（Gateway 页）有完整的状态/密钥/模型/最近调用视图 | 把这套「信息架构 + 视觉语言」移植到 frptunnel 页 |

---

## 2. 目标 / 非目标

### 2.1 目标
1. **专业 Dashboard 观感**：顶栏状态条、KPI 卡、流量趋势图、Tunnels 表、API Key 卡、Recent calls 表、自检 banner。
2. **移植主网关的「信息架构」**：沿用 Gateway 页的分区、行/卡样式、状态颜色、密度和文案习惯；不是把 90KB 的 `plugins/gateway/client.js` 照搬。
3. **数据完整**：统计每个 key / 每个 model 的请求数、token、cost、成功率、p95 时延；24h/7d 时间序列。
4. **可操作**：导入配置、apply/rollback、start/stop、自检；新建/停用 key、改限量/并发；改 `autoStart`/`checkEverySec`。
5. 深浅色都好看；1280×800 起不横向滚动；不引外部 CDN（CSP 只允许本地文件）。

### 2.2 非目标
- 不改 `internal/gateway`、`internal/access` 的源码；不监听新端口。
- 不把主网关的 gateway-key 管理、路由、供应商编辑原样搬来（它们有自己页面）。
- 不显示完整 key/token；不展示请求正文。
- 不做 npm 发布。


## 3. 硬约束与「两个壳」

frptunnel 有两张脸，能力不同：

| | 内置版（pluginrt，内核 page 槽） | 社区页版（desktop 文件夹，`magpie.page` iframe） |
|---|---|---|
| 跑在哪 | magpie 主窗口的同一 document | 沙箱 iframe（`sandbox allow-scripts`，opaque origin） |
| 能否 fetch `/api/*` | **能**（同源、无鉴权限制） | **不能**（CSP `connect-src 'none'`；只有 pagebridge 的 `usage:*`、`providers:list` 读） |
| 能否调 `/api/frptunnel/*` | 能 | 不能，除非 `magpie.page.service` + 本地 Bun 服务 |
| 数据来源 | 完整 `frptunnel` API + `/api/state` | `magpie.options`（页面设置）只有这个 |

**方案：先把内置版 Dashboard 做全（主战场）。** 社区页版做「lite」：
- 只读 `magpie.options`（`autoStart`、`checkEverySec`、`frpcConfig`）；
- 显示静态说明 + 「完整 Dashboard 需安装 built-in 版」提示；
- 如需完整数据，另起 `magpie.page.service`（Bun host，选项 `port`）暴露 `/api/frptunnel/dashboard` 的只读子集 → 第二阶段。

> 文档以下的所有 interface 都指**内置版**（kernel page，无 iframe）。

---

## 4. 总体架构

```
┌──────────────────────────── 窗口中 ─────────────────────────────┐
│  frptunnel page (kernel page, 同 document)                     │
│   ├─ dashboard.js   ← this doc：状态机 + 渲染                   │
│   ├─ dashboard.css  ← 卡片/栅格/图表                        │
│   ├─ chart.js       ← 纯 SVG 折线/柱状（无依赖）            │
│   └─ frptunnel.js   ← 旧页面的 API 调用（保留）               │
└──────────────┬─────────────────────────────────────────────────┘
               │ fetch (同源)  GET /api/frptunnel/dashboard?range=24h
               ▼
┌──────────────────── internal/gui + plugins/frptunnel ──────────┐
│ api.go      /api/frptunnel/{state,preview,apply,rollback,      │
│                      start,stop,logs,keys,selfcheck,dashboard,  │
│                      calls}                                     │
│ dashboard.go  聚合：KPI / series / byModel / byKey              │
│ stats.go      环形缓冲（5000 条）+ 24 分钟/1 小时桶 + 持久化            │
│ gate.go       serveGate: 计时、status、usage → 记一条 CallStat │
│ manager.go    听 localPort、frpc 子进程、状态                   │
└────────────────────────────────────────────────────────────────┘
```

「主网关移植」的关系：

- **直接读**（同进程、同 document 的 `/api/state`）：`state.gateway` 里主网关 listen/状态；顶栏显示「主网关 3425 ● 在」。
- **自建**：`/api/frptunnel/dashboard` 只统计 **frptunnel 的专用网关**（它本身是 `gateway.New().Handler()` 的链，不是 `gateway.Server` 那个实例的统计；不能假设主网关的 `/api/gateway/history` 含我们这里的请求）。
- **借样式**：复用 app.css 中 Gateway 页的 `.gw-*` 卡/表/状态点样式与 `--magpie-*` 变量（只读引用，不复制其 DOM id）。
- **不照抄**：`plugins/gateway/{client,keys,settings}.js` 的 22 万字符不复制——只复刻它的版式与组件语法。

---

## 5. 页面信息架构（Dashboard IA）

```
┌───────────────────────────────────────────────────────────────────────────────┐
│  FRP Tunnel   ● 运行中 · 1 个隧道 · frpc v0.72.1 · since 16:12   [自检][⋯]  │
│  ┌──────────┬──────────┬──────────┬──────────┬──────────┬──────────┐        │
│  │ 今日请求 │ 成功率   │ Token   │ 费用     │ 并发     │ p95 时延 │        │
│  │ 1,234    │ 99.1%    │ 1.2M    │ $1.23    │ 3 / 8    │ 812 ms   │        │
│  └──────────┴──────────┴──────────┴──────────┴──────────┴──────────┘        │
│ ┌ 24h 流量 ─▁▂▄▆█▆▄▂  (requests · tokens 双轴，SVG) ──────────────────────┐ │
│ └───────────────────────────────────────────────────────────────────────────┘ │
│ ┌ 隧道 Tunnels ─────────────────────────────────────────────────────────────┐ │
│ │ name      proto  localPort → remotePort       状态        延迟    操作   │ │
│ │ magpie    tcp    127.0.0.1:5678 → 公网:54929  ● online   23ms    copy   │ │
│ └───────────────────────────────────────────────────────────────────────────┘ │
│ ┌ API Keys ────────────────────────────────────  [+ 新建 Key] ─────────────┐ │
│ │ ▣ e2e-test  sk-frp-…abcd   models: *  今日 120/1000  ▓▓░ 12%            │ │
│ │   maxConc 2 · 并发 1 · 到期 — · [编辑] [禁用]                            │ │
│ └───────────────────────────────────────────────────────────────────────────┘ │
│ ┌ 最近请求 Recent calls ──────────────────────────── [全部] [刷新] ────────┐ │
│ │ 16:12:03 e2e-test  auto/deepseek-…  200  1.6s  16+1 tok  $0.0001        │ │
│ └───────────────────────────────────────────────────────────────────────────┘ │
│ ┌ 自检 Self-check ─ level ok · 0 error · 0 warn ───────────── [重新检测] ──┐ │
│ └───────────────────────────────────────────────────────────────────────────┘ │
└───────────────────────────────────────────────────────────────────────────────┘
```

### 5.1 顶部状态栏（header）
- 大标题 `FRP Tunnel`；副标题 `127.0.0.1:[listenPorts] → [serverAddr]`（serverAddr 来自 state，脱敏不改）
- 状态药丸：`running` 绿 / `stopped` 灰 / `failed` 红（读 `/api/frptunnel/state.status`）；附带 `lastErr` tooltip。
- 右侧：`自检`、`重新加载配置` 的 icon 按钮。

### 5.2 KPI 卡（6 张，数据来自 dashboard.kpi）
| 卡 | 字段 | 说明 |
|---|---|---|
| 今日请求 | `kpi.requests` | 窗口内总请求（默认 24h） |
| 成功率 | `kpi.successRate` | status<400 / total，保留 1 位小数 |
| Token | `kpi.tokens` | prompt + completion（含 reasoning） |
| 费用 | `kpi.costUSD` | USD，4 位小数 |
| 并发 | `kpi.activeConcurrency` / `kpi.maxConcurrency` | 实时（非聚合）|
| p95 时延 | `kpi.p95Ms` | 毫秒 |

- 每张卡：大数字 + 小标题 + 下方 sparkline（`series[i].requests` mini 折线），没有数据时显示 `—`。

### 5.3 流量图（24h/7d 切换）
- `series[]`：`{t, requests, tokens, costUSD, errors}`，24h=24 分钟桶（60 点），7d=1 小时桶（168）。
- 用单张 inline `<svg>`：面积折线 requests + 折线 tokens（右轴）；hover tooltip。不引库。
- 头部带 `24h | 7d` 分段按钮（默认 24h）。

### 5.4 Tunnels 表（来自 `/api/frptunnel/state.listenPorts` + config 的 proxies）
列：`proxy name`, `type`, `local (127.0.0.1:N)`, `remote (serverAddr:remotePort)`, `state` (frpc 日志/进程), `latency` (最近 selfcheck 的 dial 结果), `复制地址`。
行内操作：`复制`、`重新连接`（调用 rollback? no — start）。

### 5.5 API Keys 卡（现有 `/api/frptunnel/keys` 的富显示）
每张 key 卡：
- 名称 / key id；secret 只显示 `sk-frp-…后4位`（真实 secret 在创建后只显示一次 modal）
- `models` 的 chip 列表，`maxConcurrency`，`expiresAt`
- 用量条：`used.requests / limit.maxRequests`（% 色彩：<70 绿、<90 橙、≥90 红），同 `tokens` / `costUSD`
- 开关启用/禁用；`编辑`（限流/模型）；`重置用量`
- 一张「+ 新建 Key」卡：name/models/maxRequests/window/maxConcurrency 表单 + 一次性的 secret 展示（复制按钮）

### 5.6 Recent calls 表
- 取 `/api/frptunnel/calls?limit=50`；列：时间、key 名、model、HTTP status、耗时、`prompt+completion` tokens、cost。
- 点击一行 → 展开（`GET /api/frptunnel/calls/{id}`）：method/path、error code、usage 细项；**不显示** prompt/响应正文。
- 空态：`还没有调用`；加载骨架。

### 5.7 自检 banner
- `selfcheck.level`: ok（绿）/warn（黄）/error（红）；显示 counts 与 items 前 3 条，`查看全部` 展开列表；`重新检测` 调 `POST /api/frptunnel/selfcheck`。
- 有问题时页面顶部持续红色 banner（带 hint 链接到「设置」）。

### 5.8 设置（右滑 panel 或 tab）
- `autoStart` 开关 / `checkEverySec` 数字（复用既有 `/api/plugins/builtin` config POST）
- 配置导入：拖拽 `.toml` → 预览（原 preview JSON）→ apply / rollback；保留现有所有按钮能力
- 危险区：`停用隧道` 等。

### 5.9 左侧页内导航（可选但推荐）
`概览 / 隧道 / API Keys / 最近请求 / 自检 / 设置` 的竖向 pill；不改全局 sidebar（全局只有「插件」组里的 FRP tunnel 一个 tab）。

---

## 6. 新增 API 契约（v1）

全部为同窗口 `GET /api/frptunnel/*`（同源无鉴权，和现在 api 一样）。

### 6.1 `GET /api/frptunnel/dashboard?range=24h|7d`

```json
{
  "when": "2026-12-19T16:30:00+08:00",
  "range": "24h",
  "status": "running",
  "kpi": {
    "requests": 1234, "successRate": 0.991, "tokens": 1234567,
    "costUSD": 1.23, "activeConcurrency": 3, "maxConcurrency": 8, "p95Ms": 812
  },
  "series": [
    {"t": "2026-12-19T16:00:00+08:00", "requests": 12, "tokens": 345, "costUSD": 0.01, "errors": 0}
  ],
  "byModel": [{"model": "auto/deepseek-v4.1-flash", "requests": 120, "tokens": 9000, "costUSD": 0.12}],
  "byKey":   [{"id": "k_1a2b3c4d", "name": "e2e-test", "requests": 120, "tokens": 9000, "costUSD": 0.12}],
  "tunnels": [{"name": "magpie", "type": "tcp", "localPort": 5678, "remotePort": 54929}],
  "updatedAt": "2026-12-19T16:30:00+08:00"
}
```

规则：
- 无数据时数组为 `[]`（不能 `null`）；`successRate` 在 0 请求时 `null`，页面显示 `—`。
- 精度：`successRate` float 0..1；`costUSD` 4 位。
- range 之外 400 `{"error":"invalid range"}`。
- 响应 <50ms（5000 条内存 ring 聚合）。

### 6.2 `GET /api/frptunnel/calls?limit=50&before=<id>`

```json
{"calls":[
  {"id":12345,"time":"2026-12-19T16:12:03+08:00","method":"POST","path":"/v1/chat/completions",
   "model":"auto/deepseek-v4.1-flash","keyId":"k_1a2b3c4d","keyName":"e2e-test",
   "status":200,"latencyMs":1612,"promptTokens":16,"completionTokens":1,"costUSD":0.0001,
   "stream":false,"errorCode":""}
], "nextBefore":12300}
```

### 6.3 `GET /api/frptunnel/calls/{id}`

同一行 + `usage` 细项（`prompt_tokens_details` 等，若上游给）、`errorCode`；不返回请求/响应正文。

### 6.4 现有 API 保留（无破坏 change）
`state / preview / apply / rollback / start / stop / logs / selfcheck / keys`。
只在 `state` 上加只读字段：`uptimeSec`, `calls` 计数。

---

## 7. 遥测数据模型（新 `stats.go`）

```go
type CallStat struct {
    ID        uint64    `json:"id"`
    At        time.Time `json:"time"`
    Method    string    `json:"method"`
    Path      string    `json:"path"`
    Model     string    `json:"model,omitempty"`
    KeyID     string    `json:"keyId,omitempty"`
    KeyName   string    `json:"keyName,omitempty"`
    Status    int       `json:"status"`
    LatencyMS int       `json:"latencyMs"`
    PromptTokens     int     `json:"promptTokens"`
    CompletionTokens int     `json:"completionTokens"`
    CostUSD   float64   `json:"costUSD"`
    Stream    bool      `json:"stream"`
    ErrorCode string    `json:"errorCode,omitempty"`
}
```

- **采集**：`serveGate` 入口 `t0 := time.Now()`；用已有 `captureWriter` 取 `status` 与响应体（只取 ≤1MB 用于 usage 解析）；返回前 `stats.Record(CallStat{...})`。`usageFromResponse` 已有 → 抽出 token/cost。
- **存储**：`DataDir()/stats/`（0600）：
  - 内存 ring `[]CallStat`，容量 5000（`state` 不必持久）
  - 滚动聚合：分钟/小时桶（struct {Requests,Tokens,Cost,Errors int}），启动时读；每次 record 更新
  - 盘上 `stats/calls.jsonl`：每行一个 CallStat（无正文），保留 14 天；启动时 LoadPersisted 读回 ring，0600。
- **KPI 定义**：
  - `requests = len(all)`（range 内）
  - `successRate = status<400 / total`（`null` when 0）
  - `tokens = sum(prompt+completion)`
  - `costUSD = sum`
  - `p95Ms` = nearest-rank（sort `latencyMs` 取 p95）
  - `activeConcurrency` / `maxConcurrency` 来自现有 `gateState.flight`（实时）与 keys 的 max 总和
- **开销**：每请求 ~一次 append/更新 bucket，<1µs；ring 满覆盖。
- **不要**记录 body/prompt。日志里的 token 不落盘。

---

## 8. 前端实现计划

### 8.1 文件
| 文件 | 作用 |
|---|---|
| `internal/gui/assets/plugins/frptunnel/dashboard.js` | 主状态机：`load() → render(snapshot)`，5s 轮询 |
| `.../dashboard.css` | layout：`.frt-wrap`, `.frt-kpi`, `.frt-card`, `.frt-grid` 等；dark 用 `[data-theme=dark]` 变量 |
| `.../chart.js` | 纯函数 `sparkline(data,w,h)`、`areaChart(series,{...})` → SVG 元素 |
| `.../frptunnel.js` | 保留现有 API 调用；改为导出 `window.frptunnel = {loadState,loadKeys,...}`，在 dashboard 调用 |
| `internal/gui/assets/index.html` | 只加 `dashboard.css/js` 的 `<script>` 引用（在现有 frptunnel.js 之后） |

### 8.2 状态
```js
let state = { range: "24h", tab: "overview", dash: null, loading: true, timer: 0 }
```
- `open()`: `load(); timer=setInterval(load, 5000)`
- `leave()`: `clearInterval(timer)`
- 网络失败：顶部 `statusErr` 条；旧数据保留。

### 8.3 渲染规则
- 所有动态文本用 `textContent`，禁用 `innerHTML`（防 XSS）；用 `document.createElement`（复用 kernel 的 `el`）。
- 数据 number → `toLocaleString(locale)`，货币 `$x.xx`；时间 `HH:MM:SS`。
- 每张卡 `<section class="frt-card"><h3>…</h3><div class=frt-card-body>…</div></section>`。
- 状态色：green/amber/red 从 `--magpie-green` etc.
- Loading skeleton：`@keyframes frt-shimmer`。

### 8.4 图表
纯 SVG 无依赖：`points = map((v,i)=>({x:i/(n-1)*w,y:h-v/max*h}))`，`<path d="M…L…Z">` + `<linearGradient>` 渐变面积。hover：`mouseenter` 设置位点显示 text。max=0 时画平线。

### 8.5 设计 token / 视觉
- 沿用 `--magpie-bg/fg/fg2/muted/line/accent/...`（app.css 已有）
- Radius 12px；卡片 border 1px solid `var(--magpie-line)`；阴影只 0 1px 2px 低透明度
- Grid：`grid-template-columns: repeat(6, minmax(0,1fr))` → <1200px 3 列 → <800px 2 列
- 字号：KPI 24px/600，卡标题 13px/600 大写 letter-spacing 0.02em，副文 12px muted
- 2 套主题从 CSS 变量自动；禁止硬编码 `#fff/#000`

### 8.6 可访问性
- 所有按钮 `<button type=button>` + aria-label；表格 `<table>` caption；状态点 aria-label="status: running".

---

## 9. 后端改动清单

| 文件 | 改动 |
|---|---|
| `plugins/frptunnel/stats.go`（新） | `type CallStat`, `Stats.Add`, `Stats.Dashboard(range)`, bucket/persist |
| `plugins/frptunnel/dashboard.go`（新） | JSON response structs + `dashboardJSON(range)` |
| `plugins/frptunnel/gate.go` | `serveGate` 包一层计时 + `defer stats.Record`; `captureWriter` 读 status/usage |
| `plugins/frptunnel/api.go` | 加 `GET /api/frptunnel/dashboard`、`/calls`、`/calls/{id}`；在 state 里加 `uptimeSec` |
| `plugins/frptunnel/frptunnel.go` | 全局 `var stats = NewStats()`（或 `Default().stats`） |
| `plugins/frptunnel/stats_test.go`（新） | 边界/聚合/p95/空值/序列化 golden |

不碰：`internal/gateway`, `internal/access`, 主网关的 `/api/gateway/*` 路由。

---

## 10. 验收标准（可测）

1. **侧栏/页面**：安装后 sidebar「插件」组出现 `FRP tunnel`；点开是 dashboard，不出现页面错误卡。
2. **KPI 正确**：构造 N 条 `CallStat`（含 2 条 500，3 条 429），`dashboard` → requests=N，successRate 按 status<400 算，p95 正确。
3. **接口**：`GET /api/frptunnel/dashboard?range=24h` 返回 §6.1 JSON，`range=all` → 400；5000 条数据 <50ms。
4. **图表**：24h 有 60 个点；无数据时不报错、显示空态。
5. **视觉**：1280×800 无横向滚动；浅/深色可读；卡片 6 张 `class=frt-kpi` 完整。
6. **安全**：HTML 里没有 `sk-frp-` 明文；`calls` 无 prompt 正文；无外链请求。
7. **回归**：原 preview/apply/rollback/keys/selfcheck 全过。
8. `go test ./plugins/frptunnel`、`go test ./internal/gui -run TestBuiltin...` 通过。


## 11. 实施顺序 & 工期

| 步 | 内容 | 估时 |
|---|---|---:|
| 1 | `stats.go` + `dashboard.go` + 单测 | 0.5 d |
| 2 | API 路由 + gate 埋点 | 0.25 d |
| 3 | `dashboard.js` 骨架：header/KPI/2 表 | 0.75 d |
| 4 | `chart.js` SVG + CSS  polish | 0.5 d |
| 5 | 设置/导入/自检接回 + 自测 | 0.25 d |
| 6 | 截图评审、改 | 0.25 d |
| **合计** | | **2.5 d** |

难度：**3/5**（数据和前端为主，无核心改动）。

---

## 12. 开放问题（建议默认）

1. 是否两壳都做？**建议**：内置版做全量 dashboard；社区页 `page/` 只做 lite（options 表单），数据版另议。
2. 时间范围公开 `24h | 7d | all`? **建议**：默认 24h，做前两档。
3. 历史数据保存天数：**14 天**（calls.jsonl 逐条，无正文）。
4. 要不要加导出（CSV）? **建议**：Phase 2。
5. 是否显示主网关（3425）的实时状态? **建议**：顶栏一个只读 pill（来自 `/api/state`）。
---

## 13. 实施记录（2026-12-19）

v1 已按本方案落地：

- 后端：`plugins/frptunnel/stats.go`、`dashboard.go`（内存 5000 条 ring、KPI/series/byModel/byKey）、`gate.go` 埋点（CallStat + usage detail）、`api.go` 新增 `/api/frptunnel/dashboard`、`/calls`、`/calls/{id}`、state 加 `uptimeSec`。
- 前端：`chart.js`（纯 SVG）、`dashboard.js`（KPI/隧道/模型/Key/最近请求/自检渲染）、`dashboard.css`、重写 `frptunnel.js`（5s 刷新，leave 清理 timer）。
- 测试：`go test ./plugins/frptunnel`（含 BuildDashboard/CallsPage/UsageDetail）、builtin 资源测试、`go build ./...` 通过。
- 部署：Pi `feat-frptunnel-dash.261219`，`/api/frptunnel/dashboard?range=24h` 返回正常；一次 `/v1/models` 调用 → requests=1。- v1.1 polish: 模型 Top 加占比列/小标题；流量图加 Token 折线 + 图例；KPI 按指标各自 sparkline；`frtUpdated` 更新时间；隧道表「复制地址」按钮；新增 `.frt-subhead/.frt-legend/.frt-chart-line2/.frt-copy/.frt-updated` 样式。