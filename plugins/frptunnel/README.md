# frptunnel — FRP 隧道（magpie 内置插件）

magpie 的「FRP 隧道」内置插件（`pluginrt`）：

- 读入 frpc 配置文件 → 按配置里每个 proxy 的 `localPort` 在 `127.0.0.1:<localPort>` 开「专用 API 网关」；
- 专用网关 = `gateway.New().Handler()`（magpie 主网关 Handler 同进程复用）+ 插件自己的闸门：
  独立 API key（`sk-frp-…`）→ 模型白名单 → 限量（请求/token/费用）→ 并发；
- 内嵌 frpc（`bin/frpc_linux_arm64` / `bin/frpc_windows_amd64.exe` / `bin/frpc_linux_amd64`）作为子进程；
- 自我检测 / 回滚；插件页在 Settings → Plugins → Built-in →「FRP tunnel」。

## 嵌入 frpc

`bin/` 目前是占位文本。正式构建前把官方 frp release 的二进制放到：

- `bin/frpc_linux_arm64`（Pi）
- `bin/frpc_windows_amd64.exe`（Windows）
- `bin/frpc_linux_amd64`（可选）

然后 `go build ./...` 即可（`go:embed`）。自检会报 `frpc_binary_missing` 直到换入真二进制。

## 页面接口

`/api/frptunnel/*`：state、preview、apply、rollback、start、stop、logs、selfcheck、keys。
