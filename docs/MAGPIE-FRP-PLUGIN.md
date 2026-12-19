# magpie「FRP 隧道」内置插件方案（v4.1 — 端口跟配置走 + 自我检测）

| 项 | 值 |
|---|---|
| 日期 | 2026-12-19 |
| 状态 | **新方案 v4.1**：v4 的「端口跟配置走」之上，加**自我检测**（§3.8） |
| 取代 | 已废弃的 [MAGPIE-TUNNEL-API.md](MAGPIE-TUNNEL-API.md)（3426 改核心方案已回滚）及 v1–v3 草案 |
| 不改 | `internal/gateway` 原文件、`internal/access`、网关端口 3425、页面端口 4430；**也不改用户导入的 frpc 配置文件** |

---

## 0. 一句话

**magpie 内置插件 `plugins/frptunnel`：读入 frpc 配置文件 → 照配置里每个 proxy 的 `localPort`，插件把自己的「专用 API 网关」监听到 `127.0.0.1:<那个端口>`上 → 内嵌 frpc 照着原配置连它 → 出公网。**

**不改配置文件，不覆盖它的端口。配置写哪几个端口，插件就在哪几个端口开专用 API 网关。** 独立 API key（可配模型白名单 / 限量 / 并发数）的闸门挂在网关前。

**另有自我检测（§3.8）**：自动检查环境/配置/进程/端口/闸门/key，查出问题就在页面顶部横幅提示用户（error 红 / warn 黄 + 详情 + 建议）。

```
公网 → FRP 服务器 → 内嵌 frpc → 127.0.0.1:<配置里的 localPort>（插件专用 API 网关）
       → 独立 API key → 模型白名单 → 限量 → 并发
       → gateway.Server.Handler()（magpie 主网关移植，同进程）
       → 上游 provider
```

---

## 1. 需求（用户最终口径）

1. magpie 的插件（不是 DSH 插件），内嵌 frp 客户端。
2. 插件**代理本机回环的 API 网关** → 通过内嵌 frpc 隧穿出去。
3. 有**独立 API key**；可配置 **限量、允许 key 使用的模型、并发个数**。
4. 只**导入配置文件**即可。
5. 有**回滚操作**。
6. **专用 API 网关可以把 magpie 主网关移植过来**（复用主网关的 Handler，不是另写一套）。
7. 配置文件里的**本机端口不一定** → **插件按配置来改自己的端口**（不改配置）。
8. **加一个自我检测**：检查出有问题的地方，提示用户。

---

## 2. 总体架构

```
┌──────────────────────────── 公网 ────────────────────────────┐
│ 客户端：Authorization: Bearer sk-frp-<插件独立 key>        │
└───────────────────────────────┬──────────────────────────────┘
                                ▼
                         FRP 服务器（公网节点）
                                ▲ frpc 主动连接
┌───────────────────────────────┴──────────────────────────────┐
│ magpie 进程内（plugins/frptunnel）                           │
│                                                              │
│   frpc（go:embed 官方 frpc 二进制，子进程）                 │
│        │ -c users' frpc.toml （原文件，不修改）             │
│        ▼   （照原配置连 localIP:localPort）                 │
│   专用 API 网关 127.0.0.1:<配置里的 localPort>              │
│        ├─ ① 独立 API key 校验（sk-frp-…）                   │
│        ├─ ② 模型白名单（body.model）                        │
│        ├─ ③ 限量（maxRequests / maxTokens / maxCostUSD）    │
│        ├─ ④ 并发（每 key 信号量 maxConcurrency）            │
│        ▼                                                     │
│   gateway.Server.Handler()（magpie 主网关移植，同进程）      │
│        → /v1/chat/completions /v1/messages /v1/responses …  │
│        → 上游 provider                                       │
└──────────────────────────────────────────────────────────────┘
```

### 2.1 为什么是「端口跟配置走」而不是「改配置」

用户问：改写配置简单，还是根据配置改自己的端口简单？**按配置改自己端口更简单，也更对。**

| | 改配置（v3） | 按配置改自己端口（v4，选这个） |
|---|---|---|
| 要做的 | 解析 TOML/INI → 改 localPort → 重新序列化 → 保证原字段不丢 | 只读配置 → 取出每 proxy 的 localPort → `net.Listen("127.0.0.1:<port>")` |
| 文件 | 改写用户文件（要存原/新两份、可能改坏格式） | **不动用户文件**，原样使用 |
| 端口 | 插件动态选一个空闲端口 | 配置里写什么就是什么（也就是用户期望的） |
| 多 proxy | 强制全改到一个端口 | 有几个不同端口就开几个 listener |
| 失败 | 改错一个字段→隧道去错地方 | 端口被占 → 预览直接报「127.0.0.1:3425 已被主网关占用，请把配置的 localPort 换成空闲端口」 |
| 代码量 | 解析+重写+diff 预览 | 只读值（正则/TOML 读）+ 绑定 |

### 2.2 端口规则（v4）

- 导入的 frpc 配置（TOML `[[proxies]]` / INI `[proxy]`）：逐个 proxy 读 `localPort`（`localIP` 缺省视 127.0.0.1）。
- **对每个不同的 localPort 值**，插件在 `127.0.0.1:<localPort>` 上开一个 listener（同一端口只开一个 listener，共用同一套 `pluginGate`）。
- **不修改任何配置字段**；原文件原样给 frpc 用（`-c <用户导入的路径/副本>`）。
- 如果某个 localPort 已被占用（最典型：**3425 是 magpie 主网关**）→ `preview` 直接给出错误「127.0.0.1:3425 被主网关占用；请把 frpc 配置里这个 proxy 的 localPort 改成任意空闲端口（例如 3427）再导入」——**由用户改文件，插件不动文件**。
- `localIP` 不是 127.0.0.1/localhost/留空或 0.0.0.0 → 预览警告不接管（插件只绑 127.0.0.1）；要接插件网关，请把 localIP 写成 127.0.0.1。
- 端口在 import 时校验：1–65535、整数、去重、≤32 个。
- 没有 `listenPort` 配置项（端口来自配置）；`settings.maxPorts` 只做上限。

### 2.3 为什么这样解决“回环不验 key”

- 网关 `127.0.0.1:3425` 的回环免 key 不改；它也不在插件手上。公网到不了 3425。
- 公网经 frpc → **插件专用 API 网关**（`127.0.0.1:<config 的 localPort>`）→ 必须过独立 API key、模型白名单、限量、并发 → 才调 `gateway.Handler()`。
- 专用网关的 listener 只绑 `127.0.0.1`（代码强制；非回环地址拒绑）。
- 插件不调 3425 网络端口（直接同进程 `gateway.Server.Handler()`），不加 `X-Forwarded-For` 等头。

### 2.4 专用 API 网关 = magpie 主网关移植

- `plugins/frptunnel/gateway.go`: `gw := gateway.New()` → `gw.Handler()`（与 `127.0.0.1:3425` 的主网关同一份 handler 链：`internal/gateway/gateway.go:1257-1266` 的 `routes()` + 全部中间件，除 `lanGuard` 外）。
- 全协议一致：OpenAI Chat/Responses、Anthropic Messages、Gemini v1beta、embeddings、images、audio、videos、realtime 等；路由组、模型目录、重试、错误形状、SSE、usage 全同源。
- 不调 `gateway.Front()`（它含 `lanGuard`）；只用 `Server.Handler()`（无 lanGuard，不要求 gateway key）。
- 通过 `access.WithIdentity(ctx, access.Identity{KeyID:"frp:"+k.ID, KeyName:k.Name, Models:k.Models})` → usage 看到的是插件 key 名（非 gateway key）。
- 主网关 API 升级时插件随同一个 `gateway.Server.Handler()` 自动一致，不用抄路由表。

### 2.5 请求完整链路

1. 公网客户端 → FRP 服务器 → 内嵌 frpc → `127.0.0.1:<配置 localPort>`（插件专用 API 网关）。
2. `pluginGate`：路径白名单 → 插件 key 校验 → `body.model` 白名单 → 限量 → 并发。
3. 通过 → `gateway.Server.Handler().ServeHTTP(w,r)`（原 request；ctx 里放 `access.Identity`）。
4. 响应/流式照主网关原样；gate 从响应 `usage` 回填该 key 的 tokens/cost。

---

## 3. 插件专用 API 网关（`plugins/frptunnel/gateway.go` + `proxy.go`）

### 3.1 监听 = 配置文件里读到的 localPort

- import 流程（内存解析后）：`ports := distinct(localPort of each proxy)`。
- `for p in ports { net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", p)) }`，全绑 127.0.0.1；**绑定不成功（被占）→ preview/apply 返回错误，提示用户改配置文件**（不改文件）。
- 多个 listener 共用一个 `pluginGate(gw.Handler())` 的 `http.Server`（同一 Handler 可被多个 Server 用）。`OnDispose`/stop 全部 close。
- listener 的端口不是插件选的（是配置说的），插件只顺手把 `port` 写到 state 里并显示 UI。

### 3.2 独立 API key（与 gateway key 互不相通）

- 格式 `sk-frp-` + 32 hex；新建只显示一次；`keys.json` 0600，只存 `secretHash=sha256`。
- 只认 header（`Authorization: Bearer` 或 `x-api-key`），`?key=`→400。
- `sk-magpie-…`（gateway key）打专用网关 401；插件 key 打 3425/4430 也无效。
- 字段：

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `id` | string | 自动 | `k_`+8hex |
| `name` | string | 必填 | 备注 |
| `secretHash` | hex | 自动 | sha256 |
| `enabled` | bool | true | 停用 401 |
| `models` | []string | `[]`=无模型可用 | 模型白名单：`provider/model` 精确、`provider/*`、`*` |
| `limit.window` | "day"\|"month"\|"total" | "day" | 周期 |
| `limit.maxRequests` | int | 0=不限 | 请求数 |
| `limit.maxTokens` | int | 0=不限 | prompt+completion tokens |
| `limit.maxCostUSD` | float | 0=不限 | 费用（无 cost 按 0） |
| `maxConcurrency` | int | 4 | 并发（0=不限） |
| `expiresAt` | RFC3339 | 空 | 到期 401 |
| `used` | object | 自动 | {date, requests, tokens, costUSD} |

- 插件页 API Key 区：列表/新建（一次明文）/编辑/停用/删除/清计数。

### 3.3 路径白名单（default-deny）

放行：GET `/v1/models`、`/v1/models/{id}`、`/v1beta/models`；POST `/v1/chat/completions`、`/v1/responses`、`/v1/responses/compact`、`/v1/messages`、`/v1/messages/count_tokens`、`/v1/embeddings`、`/v1/rerank`、`/v1/images/generations`、`/v1/images/edits`、`/v1/audio/transcriptions`、`/v1/audio/translations`、`/v1/audio/speech`、`/v1/videos`；GET `/v1/videos/{id}`、`/v1/videos/{id}/content`、`/v1/magpie/limit`、`/v1/realtime`；POST `/v1beta/models/{…}`。
其余（`/v1/magpie/admin/*`、`/v1/magpie/keys*`、`/v1/magpie/usage*`、`/v1/magpie/quotas*`、`/mcp/*`、`/v0/management/*`、`/`、`/api/*`、`/me`、其它）→ 404 `tunnel_route_not_found`，不交给 Handler。
路径 `path.Clean` 要等于原值；`RawPath != ""` 拒。

### 3.4 模型白名单 / 3.5 限量 / 3.6 并发

- 模型：POST body JSON `model`（限长）→ exact/`provider/*`/`*`；缺→400 `model_required`，不在→403 `model_not_allowed`；`/v1/models` 按 key 过滤。
- 限量：按 window 计 `used`；超 429 `quota_exhausted` + `Retry-After`；响应 usage 累加（OpenAI prompt+completion，Anthropic input+output，流式取最后 usage chunk，读不到只计请求）。
- 并发：每 key 信号量；抢不到 429 `concurrency_limit` + `Retry-After:1`；defer 释放。

### 3.7 Handler 接法要点

- `gw := gateway.New()` → `gw.Handler()`；`pluginGate` → 通过 → `access.WithIdentity` → `gw.Handler().ServeHTTP(w,r)`。
- 不用 `gateway.Front()`；不设任何 `X-Forwarded-*`；`RemoteAddr` 是 127.0.0.1（本机 listener）→ 主网关原 `local(r)` 行为就是“本机”。
- `pluginGate` 先拒绝带 `Origin`/`Sec-Fetch-*` 的浏览器请求（403）。
- body ≤64MiB（MaxBytesReader）；日志 `logs/proxy.log`（key 不打）。

### 3.8 自我检测（self-check，`plugins/frptunnel/diagnose.go`）

插件自带「自我检测」：**查出问题就在页面顶部横幅提示用户**（红=error、黄=warn；点「查看详情」看全部条目 + 建议）。自动跑：插件激活时、apply / rollback / start 后、frpc 意外退出后、enabled 时每 60 秒一次；页面有「重新检测」按钮。结果存 `state.lastCheck`。

返回结构：`{"level":"ok|warn|error","when":"…","counts":{"error":0,"warn":1,"ok":12},"items":[{"id":"…","level":"error","message":"…","hint":"…"}]}`（error 排前）。

| id | 级别 | 检查（触发条件）→ 给用户的提示 |
|---|---|---|
| `frpc_binary_missing` | error | 内嵌 frpc 缺失 / sha256 不符 / 不可读 → 「内置 frpc 缺失或损坏，请重新安装插件」 |
| `gateway_down` | error | `127.0.0.1:3425` TCP 连不上 → 「magpie 主网关没有在 127.0.0.1:3425 监听，先确认主服务正常」 |
| `no_config` | warn | 还没有导入过配置 → 「尚未导入 frpc 配置文件」 |
| `config_changed` | warn | 导入后原配置文件内容变了（sha 对比） → 「配置文件在导入后改过了，请重新导入」 |
| `frpc_verify_failed` | error | `frpc verify` 非 0 → 回显错误行（token 打码） |
| `localport_occupied` | error | `net.Listen("127.0.0.1:<localPort>")` 失败 → 「127.0.0.1:3425 被主网关占用，请把配置的 localPort 改成空闲端口（如 3427）再导入」；其它端口 → 「端口 X 被占用，改配置的 localPort」 |
| `localip_not_loopback` | warn | localIP 不是 127.0.0.1/留空 → 「插件只接管 127.0.0.1:<port>，localIP 请写 127.0.0.1」 |
| `no_proxies` | error | 配置里没有 `[[proxies]]` → 「配置里没有 proxy」 |
| `frpc_not_running` | error | state.enabled 但 frpc 进程不在 → 附最后退出码/最后一行日志 |
| `login_failed` | error | frpc 日志有 login to server failed / auth/token 关键词 → 「FRP 登录失败：检查 serverAddr/serverPort/auth.token」 |
| `connect_failed` | error | 日志 connection refused / dial tcp 超时 → 「连不上 FRP 服务器：检查 serverAddr/serverPort 与网络」 |
| `remote_port_used` | error | 日志 port already used → 「远端 remotePort 被占用，换一个」 |
| `listener_missing` | error | state 里应监听的 `<port>` 没在听 → 「专用网关端口 <port> 未监听」 |
| `gate_not_enforcing` | error | 自检向专用网关发一个无 key 的 GET /v1/models，**期望 401**，不是 → 「专用网关没拦住无 key 请求，立即停用」 |
| `no_api_key` | warn | 没有 enabled 的 key → 「还没有可用的 API key，客户端会全部 401」 |
| `key_empty_models` | warn | enabled key 的 `models=[]` → 「key <name> 没允许任何模型」 |
| `quota_low` | warn | 某 key 用量 ≥90% 的限额 → 「key <name> 的额度快用完（95%）」 |
| `key_expiring` | warn | 到期 <7 天 → 「key <name> 将在 N 天后过期」 |
| `legacy_3426` | warn | 环境里还有 `MAGPIE_TUNNEL_ADDR` / 3426 仍在监听 → 「遗留的 3426 配置还在，请清理」 |

- **提示方式**：页面顶部横幅（error 红/warn 黄）+「查看详情」列表（每条 id/message/hint）；apply 后如果自检有 error → 直接弹窗并停止（走 §5 自动回滚）；有 warn → 横幅常驻但可继续。
- 自检里的探测请求不算入 key 的限额/并发；不写 key 明文；`frpc verify` 的 token 输出打码。

---

## 4. frpc 与配置导入（用户只做这一步）

### 4.1 内嵌 frpc

- `plugins/frptunnel/bin/frpc_linux_arm64`、`frpc_windows_amd64.exe`（+可选 linux-amd64/darwin-arm64）；官方 frp release 固定版本，Apache-2.0 + LICENSE + sha256。
- per-OS/arch `//go:embed`（build tag，只嵌本平台）；首次解 `settings.Dir()/frptunnel/bin/frpc-<sha8>`（0700）并验 sha256。
- `exec.CommandContext(exe,"-c",<用户的配置路径>)`；Linux Pdeathsig SIGKILL，Windows Job Object；清 stale pid；`logs/frpc.log` 轮转。

### 4.2 「导入配置文件」—— 不改文件，按 localPort 起自己的端口

1. 页面 `<input type=file>` 选 frpc.toml（TOML/INI）→ 读文本（≤1MiB）→ POST preview。
2. 解析→ 收集 `ports = distinct(localPort)`；`localIP` 缺省当 127.0.0.1。
3. 试试每个 `127.0.0.1:<port>` 能否 bind：能→列「将监听 127.0.0.1:<port>」；**不能（被占）→ 报错：多半是 3425 被主网关占用，请把配置上的 localPort 改成空闲端口（如 3427）再导入**。
4. `frpc verify -c <原文件>`（官方命令）→ 非法则回显（token 打码）。
5. 预览列：server、每个 proxy 的 name/type/local→remote、将监听的端口列表、warnings。
6. 「应用配置」→ 按上面 ports 起 listener → 起 frpc（用它原来的文件）→ 15s 内 log 有 success → 成功；否则 §5 回滚。

**强调**：**你不改配置、插件也不改你的配置**。你在配置里写什么 localPort，插件就在那个 localIP 的 127.0.0.1 上开专用网关；你想换端口就改配置文件后重新导入即可。

### 4.3 为什么只导入配置文件就够了

- server / port / token / proxy 全部原样用；
- 不用填任何表单项，也不改字段；
- 插件读取配置决定自己监听哪几个端口。

---

## 5. 回滚操作

- **自动回滚**：apply 失败（15s 无 success/退出）→ `state.current=previous` → 用旧配置的端口重启 → 页面「已自动回滚到上一版（原因…）」。
- **手动「回滚上一版」**：`state.previous` 的配置= current 并重启；history 记 rollback。
- **停用插件**：OnDispose → 停 frpc、关这些 listener、撤页面；无 systemd/注册表/服务/防火墙。
- **清数据**：删 `~/.config/magpie/frptunnel/`（含 keys.json）；代码删 `plugins/frptunnel` + all.go import + gui api 文件即可。
- 上轮 3426 已回滚（Pi feat-pwa2.261206，无 3426，git 干净）。

---

## 6. 文件 / 模块

（同 v3，名不变）

| 文件 | 职责 |
|---|---|
| `plugins/frptunnel/frptunnel.go` | pluginrt.Manifest：ID frptunnel、nav.page、Client、Settings、Apply、InUse |
| `plugins/frptunnel/gateway.go` | `gateway.New().Handler()` 挂 `pluginGate`；按配置 localPort 的 listener 列表（多端口） |
| `plugins/frptunnel/proxy.go` | pluginGate：路径白名单、key 校验、模型白名单、限量、并发；access.WithIdentity；usage 回填 |
| `plugins/frptunnel/keys.go` | 独立 key store + used |
| `plugins/frptunnel/manager.go` | frpc 子进程（start/stop/健康/退避/自动回滚） |
| `plugins/frptunnel/store.go` | `~/.config/magpie/frptunnel/`（state/configs/history/logs）原子写 0600 |
| `plugins/frptunnel/validate.go` | 解析 localPort、端口可用性检查、`frpc verify`、token 打码 |
| `plugins/frptunnel/diagnose.go` | 自我检测：环境/配置/进程/端口/闸门/key 检查项 + 分级结果（§3.8） |
| `plugins/frptunnel/embed_*.go` | go:embed frpc |
| `plugins/frptunnel/client.js` + i18n + css | 插件页 |
| `internal/gui/frptunnel_api.go` | `/api/frptunnel/*` |
| `plugins/all/all.go` | + import |
| 测试 | ... |

**不改** `internal/gateway` 原文件、`internal/access`。

---

## 7. 接口

同 v3 + `state` 返回 `listenPorts: []int`（来自配置的字段，不是设置）；preview 返回 `listenPorts:[]`, 每 proxy 不改写提示（`note:"不改配置，将监听 127.0.0.1:<port>"`）。
新增：`POST /api/frptunnel/selfcheck` → 立即跑一遍自检并返回 `{level,counts,items[]}`；`GET /api/frptunnel/selfcheck` → 返回 `state.lastCheck` 缓存。页面顶部 `selfcheck` 横幅读它。

---

## 8. 安全约束

| 规则 | 说明 |
|---|---|
| 专用网关只绑 127.0.0.1 | 代码强制；非回环 localIP 只能在 127.0.0.1 上起（并警告） |
| 独立 key | 必须；无/错/停用/过期 401；`?key=` 400 |
| 路径白名单 default-deny | §3.3 |
| 模型白名单/限量/并发 | §3.4-3.6 |
| 复用主网关 Handler | 只调 `gateway.Server.Handler()`，不调 Front，不加转发头 |
| 拒绝浏览器 | Origin/Sec-Fetch → 403 |
| 体限/脱敏 | 64MiB; 日志不写 key/token；keys 只存 sha256 |
| 不改配置 | 读 localPort 做 listener；端口被占 → 报错让用户改（不自动改） |
| 无系统改动 | 无 systemd/注册表/服务/防火墙 |

---

## 9. 验收/测试

| # | 场景 | 期望 |
|---|---|---|
| 1 | 导入 frpc.toml（localPort 写 34567）| 预览「将监听 127.0.0.1:34567」；apply 后 listener 在该端口；文件内容未变（sha 同原文件）|
| 2 | localPort 写 9999 / 4430 可用 | 插件监听对应端口，不影响 4430 原来的 ; 4430 已被 page 服务占用 → 报被占（因为 4430 在 listen）|
| 3 | localPort 写 3425 | **预览报：3425 被主网关占用，请改配置 localPort（如 3427）**，不覆盖配置 |
| 4 | 无 key/junk 打专用网关 | 401 |
| 5 | 有效 key GET /v1/models | 200 只列该 key models |
| 6 | 模型不在白名单 | 403 model_not_allowed |
| 7 | 超限 / 并发 | 429 quota_exhausted / concurrency_limit |
| 8 | admin/mcp/`/` | 404 不转发 |
| 9 | 新版 server 不可达 | 15s → 自动回滚上一版 |
| 10 | 手动回滚 | 切回并 running |
| 11 | 停用插件 | frpc 杀、listener 全关、无残留 |
| 12 | 多 proxy 不同 localPort | 每个 localPort 一个 listener 全工作 |
| 13 | 流式 | SSE 无缓冲；usage 回填 |
| 14 | 3425 回环 no key 回归 | 200 |
| 15 | 删除内嵌 frpc / 改坏 sha → 自检 | error `frpc_binary_missing`，页面红条 |
| 16 | 配 localPort 被占 → 自检 | error `localport_occupied`，带改端口提示 |
| 17 | frpc 停掉 / token 错 → 自检 | error `frpc_not_running` 或 `login_failed`，页面提示 |
| 18 | 无 API key 或 key models 空 → 自检 | warn `no_api_key` / `key_empty_models` |
| 19 | 无 key 探测专用网关不是 401 → 自检 | error `gate_not_enforcing` |

单元：`TestFRPLocalPortsFromConfig`（3425/34567/9999/多 proxy 去重）、`TestFRPBindPortInUseError`、`TestFRPKeyAuth/Models/Quota/Concurrency`、`TestFRPManagerAutoRollback`、`TestFRPNoConfigMutate`（import 后原文件 sha 不变）、`TestFRPSelfCheckItems`（逐条 error/warn 的构造）、`TestFRPSelfCheckGateEnforcing`。

---

## 10. 技术路线与难度评估（待批准后开工）

| 步骤 | 做什么 | 难度 | 估时 |
|---|---|---:|---:|
| 0 | `plugins/frptunnel` 空壳 Manifest、nav.page、all.go import | 低 | 0.2d |
| 1 | 专用 API 网关：`gateway.New().Handler()` + pluginGate + **按配置 localPort 的多 listener** | 中 | 1d |
| 2 | 独立 key（sha256）、模型白名单、限量、并发、usage 回填、/api keys* | 中 | 1.5d |
| 3 | frpc go:embed、读配置 localPort（TOML/INI 只读）、端口 bind 校验、子进程管理 | 中 | 1–1.5d |
| 4 | 回滚：state.previous、自动回滚、手动、history | 低中 | 0.5d |
| 5 | 插件页 UI：导入预览/状态/API Key/回滚/日志/自检横幅 | 中 | 1d |
| 5b | **自我检测**：diagnose.go 全部检查项 + 页面横幅 + `/api/frptunnel/selfcheck` | 中 | 0.5–1d |
| 6 | 单测 + Pi 实测 + Windows 构建 | 中 | 1d |

**总：约 4–5.5 个工作日，总体难度 3/5（中等）**——比 v3（改配置）少了一道「配置重写+序列化」的坑；自检项多为读状态/探活，风险低。

风险点：`gateway.New().Handler()` 同进程复用是否完全无副作用（中，退路 `NewTunnelHandler()` 薄封装）；SSE usage 统计（中）；多端口 listener 与端口被占处理（低中）；frpc 子进程跨平台清理（中；自检能把这类问题显示出来）。

**当前未开工，等用户准许。**

---

## 13. 实施状态

- 核心实现与本地验证完成（过程与部署细节仅留内部记录，不随文档发布）。

---

## 14. v4.2 更新：隧道专用代理与自检

- 新设置 `tunnelProxy`（Settings，默认空）：只给 frpc 用的 HTTP 代理 URL，如 `http://127.0.0.1:7890`。**不影响 magpie 模型流量**；空则沿用 magpie 的代理环境。
- 实现：`WithTunnelProxy(text, proxy)` 在派生副本 `configs/<id>.runtime.toml` 的顶部加 `transport.proxyURL = "..."`；原导入配置从不改。`POST /api/frptunnel/reload-settings` 立即套用并重启 frpc。
- 自检 `connect_failed` 只看**本次启动之后**的日志（`LastIndex("start frpc service for config file")` 之后），不再被以前的超时旧行误报。
- 每次 Start 成功清 `lastErr`。
- 验证：设 `tunnelProxy=http://127.0.0.1:7890` 时生成 runtime 配置并尝试（该端口当时也不通，已清空回直连）；清空后 selfcheck `level: ok`，state `running lastErr=''`。