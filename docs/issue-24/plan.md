# Issue #24 · 实现方案

1. 模型层新增 `SandboxMetricsPoint`（Python dataclass / TS interface + `from_wire`/`parseSandboxMetricsPoint`），逐字段对齐 `openapi.yaml`。
2. `Sandbox` / `AsyncSandbox` 增加 `get_metrics(start, end)`，通过控制面传输访问 `/sandboxes/{id}/metrics`，校验 Unix 秒边界后单次请求。
3. 传输层增加可选数据面探针：网关传输启用，控制面传输不启用；失败时用同一客户端发起 5s `/health` 请求，按 404 / 2xx / 超时三分类追加文案。
4. CLI 在 `api/rest/manager` 补齐 metrics 契约类型与请求/响应解析，`internal/client` 提供 `GetSandboxMetrics`，`cmd/sandbox.go` 新增 `metrics`：
   - 默认单行摘要（时间范围、点数、CPU/内存均值与峰值）；
   - `--json` 输出点数组；
   - `--follow` 按 `--interval`（默认 5s）增量拉取，沙箱非 running 或 404 时以退出码 0 结束。
5. 三端补充单元测试，覆盖正常解析、边界校验、错误类型映射、探针三分类与探针失败不覆盖原错误。
