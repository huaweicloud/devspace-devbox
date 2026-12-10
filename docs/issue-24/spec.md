# Issue #24 · 数据面观测消费侧

## 目标

补齐本仓对数据面观测能力的消费侧：两套 SDK 的 `sandbox.get_metrics(start, end)`、数据面失败探针式错误分类，以及 CLI `devbox sandbox metrics`（单行 / JSON / `--follow`）。

## 范围

- python-sdk：`SandboxMetricsPoint` 模型、`Sandbox.get_metrics` / `AsyncSandbox.get_metrics`、数据面探针、pytest。
- js-sdk：`SandboxMetricsPoint` 模型与解析、`Sandbox.getMetrics`、数据面探针、vitest。
- cli：Manager metrics 契约类型与方法、`internal/client` 包装、`sandbox metrics` 子命令与 i18n、Go 测试。

不在本仓：envd 三接口本体、orchestrator 采集与 ClickHouse、Manager 服务端实现。

## 契约

- 历史查询：`GET /sandboxes/{id}/metrics?start=&end=`，`start`/`end` 为含端点的 Unix 秒；缺省由服务端取该沙箱首末样本。
- 采样点字段：`timestamp`、`timestampUnix`、`cpuCount`、`cpuUsedPct`、`memTotal`、`memUsed`、`memCache`、`diskTotal`、`diskUsed`、`cpuPossible`、`cpuTarget`、`cpuTargetAttempts`、`cpuWritePendingMs`、`envdVersion`（无 `oomKills`）。
- 错误：503 → `ServiceUnavailableError`，401 → `AuthenticationError`，404 → `NotFoundError`；`start > end` 或负值由客户端直接拒绝。

## 探针

仅在数据面请求失败时触发一次 `/health` 探测（独立 5s 超时、不重试、探针失败被吞掉）：

| 探测结果 | 追加文案 |
| --- | --- |
| 404 | 沙箱已删除或已停止，重试无用 |
| 2xx / 204 | 沙箱存活，瞬时问题（端口或代理） |
| 超时 / 无响应 | 沙箱不可达，网络问题或 envd 未就绪 |

只追加 `message`，不改变错误类型、状态码或重试语义；控制面失败不触发。
