# MAGPIE-FRPTUNNEL-DASHBOARD — 自审报告

日期：2026-12-19 · 范围：dashboard v1 全部产出（Go 后端 + 前端 + 文档 + 部署）

## 结论

通过。无阻断项；发现的 6 个问题都已修并回归。

## 发现与修复

| # | 严重度 | 发现 | 修复 |
|---|---|---|---|
| 1 | 中 | 24h 系列 288 点，验收写「60 个点」 | `rangeSpec` 改 24h=24 分钟桶 → 60 点；`dashboard_test` 断言改 60 |
| 2 | 中 | 统计只在内存，重启清零；文档写「14 天持久化」 | 新增 `stats_persist.go`：`stats/calls.jsonl` 0600，`LoadPersisted` 在 `Apply` 读回；测 `TestStatsPersistRoundtrip`；重启后 requests 保留实测通过 |
| 3 | 低 | 顶栏没展示主网关信息 | 顶栏加 `#frtMainPill`；`loadMainGateway()` 读 `/api/state.gateway`（只读） |
| 4 | 低 | `renderTunnels` 多塞了一个空 `<thead>` | 改为单个 thead |
| 5 | 低 | `dashboard.css` 用了不存在的 `--magpie-*` 变量（暗色回退成白底） | 全部换成 app.css 的真实 `--bg/--card/--line/--fg/--muted/--accent/--green/--red/--amber` |
| 6 | 低 | `CallsPage.nextBefore` 最后一页也返回 id | 仅 `len(out)==limit` 才返回下一游标 |

同时修了：`stats.LoadPersisted` 对超过 5000 条截尾、过期行回写裁剪；文档把「5 分钟桶 288 点」「YYYY-MM-DD 聚合文件」同步成实际实现。

## 验收对照

1. **sidebar/page**：内置版 page 注册有 `data-view="frptunnel" data-feature="frptunnel"` 静态入口；served index 能 grep 到 `chart.js/dashboard.js/dashboard.css/frptunnel.js`。✓
2. **KPI 正确**：`TestBuildDashboardAggregates`：3 条（1 条 500）→ requests=3，successRate=2/3，tokens=40，cost=.06，p95=300。✓
3. **接口**：`/api/frptunnel/dashboard?range=24h` 线上返回（series=60, kpi）；`range=bad` → 400 `invalid range`。✓
4. **图表**：24h series=60 实测；空数据空态不报错。✓
5. **视觉**：新增 dashboard.css 卡/栅格/浅深变量；未用硬编码白。⚠ 未做真实浏览器截图（仅 served HTML/JS 检查与 API 验证）。
6. **安全**：CallStat 无 body/prompt/secret；keys view 不返 secret；无外链。✓
7. **回归**：`go test ./plugins/frptunnel ./internal/pluginrt` + `go test ./internal/gui -run ...` 全过；`go vet ./plugins/frptunnel` 0。✓
8. 构建：`go build ./...` 0；Pi 部署 `feat-frptunnel-dash.261219` active。✓

## 线上验证

- `/api/frptunnel/dashboard?range=24h` → `{series:60, kpi:{requests:0,...}}` → 一次 `/v1/models` 后 `requests:1, successRate:1, p95Ms:220`；`/api/frptunnel/calls` 有该条。
- 重启 magpie 后 dashboard `requests:1`（`stats/calls.jsonl` 恢复，文件 225B、0600）→ 持久化验证。
- `/plugins/frptunnel/frptunnel.js` 里有 `frtMainPill`。

## 剩余风险 / 未做

- 浏览器截图未验（工具不可用）；语义/结构靠代码 + API 测。
- 主网关 pill 只显示 `/api/state.gateway` URL，不做主网关存活探针。
- `stats/calls.jsonl` 只在 `LoadPersisted` 时裁剪旧行（长期运行下文件会增长，下个 Apply 处理）。
- 社区 page 版是 lite：只显示 pagebridge 允许的 `usage:summary`/`providers:list` 卡，不含 frptunnel 完整数据。
