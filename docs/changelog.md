---
title: 更新日志
description: DevBox 的版本与能力变更记录。
---

# 更新日志

## 2026-12-10

### 新增

- 暂停/恢复按场景选择快照类型：`pause`、`resume`、`connect` 接受 `memory: false`，只持久化文件系统，快照更小、暂停更快；省略或 `memory: true` 保持全量内存快照。
- 创建参数 `lifecycle.snapshot`（`memory` / `filesystem`，默认 `memory`）选择超时暂停的快照类型；`autoPauseMemory: false` 作为 E2B 兼容别名，两者冲突返回 400。
- 快照类型回显：沙箱对象 `lifecycle.snapshot` 可读取；旧服务端缺失该字段时按 `memory` 兼容。
- 错误码：`lifecycle.snapshot=filesystem` 与 `autoResume=true` 返回 400 `auto_resume_requires_memory_snapshot`；显式 `memory: true` 恢复仅文件系统快照返回 409 `memory_snapshot_required`。
- CLI：`devbox sandbox pause|resume --memory=false`、`devbox sandbox create --lifecycle.snapshot filesystem`，中英文案同步。

### 变更

- Python / JS SDK 移除从未生效的 `mode` 参数（原值一律抛错）；改用 `memory` 布尔开关，0.1.0 预发布期间无迁移成本。
- 恢复省略 `memory` 时按快照实际类型自适应：有内存快照恢复现场，仅文件系统快照冷启动。

## 2026-11-27

### 新增

- DevBox 发布：华为云云端隔离沙箱，程序在本地或应用服务器运行，命令与文件操作发生在远端沙箱内。
- Python SDK（`devbox-sdk`，Python 3.10+，同步 API 与 `AsyncSandbox`）。
- JavaScript / TypeScript SDK（`devbox-js-sdk`，Node.js 20.18.1+，Promise / async 风格）。
- CLI：单文件二进制、中英双语，支持 Linux / Windows、x86-64 / ARM64。
- Agent Skill：面向 AI Agent 的技能包，把沙箱能力变成对话中可直接调用的动作。
- 生态兼容 E2B，已有调用方式可迁移，见 [E2B 兼容说明](./api/sandboxes.md#e2b)。

### 核心能力

- **全生命周期**：创建 / 连接 / 暂停 / 恢复 / 删除；TTL 10–86400 秒，`set_timeout` 重设、`refresh` 只延不累加。
- **暂停即快照**：内存与磁盘一起保存，恢复后仍是同一个沙箱，文件与未结束的进程都在；超时支持自动转为暂停。
- **命令与进程**：前台、后台、实时流式输出、stdin、信号、进程重连与列表。
- **文件系统**：读写、上传下载、目录监听、批量 stat / 移动 / 删除。
- **交互式终端**：完整 PTY，`start` / `connect` / `resize`，本地终端直连沙箱 shell。
- **Git 工作流**：clone / status / checkout / add / commit / pull / push / config。
- **运行时可观测**：EnvD 指标、环境变量、健康检查。
- **双平面鉴权**：管理面 `X-API-Key`，数据面短时 `connectToken`；SDK 不持久化凭证，也不随重定向外发。
