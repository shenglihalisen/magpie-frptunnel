# MAGPIE-FRPTUNNEL — 全面审查与防刷报告

日期：2026-12-20 · 范围：frptunnel 公网 gate（127.0.0.1:<localPort>，经 frp 暴露）、
Dashboard API（/api/frptunnel/*，4430 GUI 上）、stats 存储、SSE、日志/历史接口。

## 结论

可用；发现 7 个可被刷/放大类问题，**已全部修复并有测试**。

## 已修问题（按风险）

| # | 级别 | 问题 | 修复 |
|---:|---|---|---|
| 1 | 高 | 无 key / 错 key 的 401 请求也会 `defaultStats.Add` → 攻击者可几分钟把 5000 条 ring 与 `stats/calls.jsonl` 刷满 | 仅 `rec.KeyID != ""`（已认证）才入统计；未认证请求只走内存 token bucket |
| 2 | 高 | 未认证请求无限流：每请求都找 key（load keys file）并写日志 | `gateState.allowInvalid()` token bucket：burst 120，20/s；超限 429 `too_many_invalid_requests`，不写统计 |
| 3 | 高 | 只有每 key 的 maxConcurrency，没全局并发上限：64MB 大 body × 无限并发可打满内存 | `globalMaxFlight = 64`（全局 in-flight），超限走 429 concurrency_limit；保留 per-key cap |
| 4 | 中 | `stats/calls.jsonl` 只增不减 → 有 key 的长期流量也能写满盘 | `persistCall` 到 16MB 就 rotate：files → `calls.jsonl.1`（只留一代），环 5000 仍上限 |
| 5 | 中 | `/api/frptunnel/logs?tail=` 可任意大值，整文件读内存 | clamp：1..2000，越界回 200（默认） |
| 6 | 中 | SSE `/api/frptunnel/events` 无并发上限 → 本地多标签页可以刷 CPU（每 2s BuildDashboard） | 全局最多 8 条 stream，超限 429；前端有 SSE 时不再开 5s 轮询（仅 onerror fallback） |
| 7 | 低 | 5s setInterval 与 SSE 同时跑（重复渲染） | 同上：有 EventSource 只用 SSE；onerror 才 fallback 轮询 |

## 其它检查

- 路由白名单：`path.Clean` 等值 + 拒 `RawPath`/`?key=`/Origin|Sec-Fetch-* → 无跨路径/浏览页 CSRF；`Origin` 请求被 403。
- key 不落 HTML：`KeyViews` 无 `secretHash`；日志无 key 明文。密钥只存 sha256。
- body：`MaxBytesReader` 64MiB; 只读 `model` 字段用于白名单。
- timing：`ttftMs/latencyMs` 只来自本进程，无外部可注入。
- `/api/frptunnel/*` 走 4430 GUI 的 webGuard（MAGPIE_WEB_KEY），不是公网无鉴权接口；公网只有 54929 的 /v1 模型路由。
- 测试：`gate_guard_test.go` 验证 token bucket (约 120)与 global cap；`go test ./plugins/frptunnel` 全过。

## 残余（非阻塞）

- 已认证 key 的限流靠该 key 的 maxRequests/maxConcurrency 配置；无默认的全局请求速率（在单机小流量场景可接受，可再加）。
- frp 网关收到的 remote 都是 127.0.0.1，无法按来源 IP 限；已用全局桶。
- 64MiB body 上限仍高（×global 64=高内存最坏）；如果再做可下到 8–16MiB。
- `stats/calls.jsonl.1` 在重启后不读回（保守丢弃比读坏好）。

---

## 二次审查（12-20）：残余问题已修

1. 配额 TOCTOU — `gateState.tryAcquire(key)` 在同一个锁里看 `used + pending` 并预留 `pending[id]++`；`maxRequests` 并发不再超发（`TestTryAcquireReservesMaxRequests`）。
2. 请求超时 — `context.WithTimeout(r.Context(), 30 * time.Minute)` 覆盖 `next.ServeHTTP`；慢请求 30 分钟后自动断。
3. 请求体 — `maxBody` 64MiB → 16MiB；`gateState.reserveBody/releaseBody` 全局 128MiB body 预算，超限 429 `body_budget_exhausted`。
4. SSE range — `/api/frptunnel/events?range=` 生效，前端 EventSource 带 range，切 range 时重建（不再被 2s 后的 24h 覆盖）。
5. 告警 — 增加 MaxTokens / MaxCostUSD 的 80%/90% 阈值。
6. stats 轮转 — `LoadPersisted` 先读 `calls.jsonl.1` 再读主文件，合并排序后写回并删 .1，不丢数据。
7. 小项 — `gateState.invalidCount()` → dashboard `invalidAuth`（页面显示「已拦截无效 Key 请求 N 次」）；`LogTail` 改为从文件尾按 64KiB 块读，不再整文件 `os.ReadFile`。