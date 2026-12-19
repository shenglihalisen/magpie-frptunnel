# 安装到 magpie 源码（overlay）

本目录就是 magpie 源码根的 overlay：

- `plugins/frptunnel/` → `magpie/plugins/frptunnel/`
- `internal/pluginrt/http.go` → `magpie/internal/pluginrt/http.go`
- `internal/gui/frptunnel_api.go` → `magpie/internal/gui/frptunnel_api.go`
- `internal/gui/api.go` → `magpie/internal/gui/api.go`（`builtinRoutes(mux)` 后加了 `frptunnelRoutes(mux)`）
- `internal/gui/assets/plugins/frptunnel/` → 同路径
- `internal/gui/assets/index.html`、`internal/gui/assets/i18n.js` → 同路径（已加 script/css 与四语言文案）
- `plugins/all/all.go` → 同路径（已加 `_ "github.com/yetone/magpie/plugins/frptunnel"`）
- `docs/MAGPIE-FRP-PLUGIN.md` → 设计与验收全文

## 构建

```bash
# 在 magpie 源码根
go run ./build/assetpack internal/gui/assets internal/gui/assets.zip
go build ./...
# Pi: CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -tags "nogui packedassets" -trimpath -ldflags "-s -w -X main.version=..." -o magpie .
```

## 注意

- 内嵌 frpc 为官方 frp **v0.72.1**：`bin/frpc_linux_arm64`（15,532,194 B）、`bin/frpc_windows_amd64.exe`（17,434,624 B）、`bin/frpc_linux_amd64`（17,465,506 B）。
- `internal/gateway`、`internal/access` 未改。
- 这是 Go 内置插件（pluginrt），**不是** npm/OpenCode 社区插件；不能用 `magpie plugin add <npm 包>` 安装。
