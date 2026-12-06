# 任务 001：Codex 转接器（codex-bridge）

## 背景

Claude（桌面应用 / 云端会话）需要把开发任务派给本机 Codex，并拿回结果。Codex CLI 自 0.154.0 起删除了 `codex mcp-server`，现有社区工具要么依赖它，要么不能限制目录。需要一个自己维护、行为透明的转接器：对 Claude 表现为一个 **stdio MCP 服务**，内部调用本机 `codex exec`。

本机环境：Windows 10/11，Node 24，Codex CLI 0.172.0（`C:\Users\汗滴禾下土\AppData\Roaming\npm\codex.cmd`），ChatGPT 账号登录，可用模型 `gpt-6.2-sol`、`gpt-6.2-astra`。

## 交付物

- `tools/codex-bridge/server.mjs`：服务主程序（ESM，单文件为主，可拆少量辅助模块）。
- `tools/codex-bridge/README.md`：用途、配置方法（含下文 Claude 配置片段）、环境变量、工具说明、排错。
- `tools/codex-bridge/test/`：自动化测试，用**假的 codex 程序**跑，不调用真实模型。
- `package.json` 增加脚本 `"bridge:test"`。依赖只用仓库已有的 `@modelcontextprotocol/sdk` 与 `zod`，不新增第三方包。
- **不修改** Sales Buddy 产品代码（`apps/`、`packages/`、`tests/` 等）。

## 先核实再实现

动手前先运行 `codex exec --help` 和 `codex exec resume --help`，以 0.172.0 的真实参数为准，确认并在 README 里写明：
- 指定工作目录、沙箱模式、模型的参数；
- 非交互下不弹审批的方式（审批策略设为 never）；
- 从 stdin 读取提示词的方式（提示词一律走 stdin，避免 Windows 引号和中文转义问题）；
- 输出 JSON 事件流、把最终回复写入文件的参数；
- 如何取得会话 ID，以及如何用会话 ID 继续对话。

如果某项能力 CLI 不支持，在 README 里说明，并用最接近的方式实现，不要假装支持。

## 工具设计（MCP tools）

长任务可能超过 MCP 客户端的单次调用超时，所以以**异步任务**为主：

### `codex_start`
启动一个 Codex 任务，立即返回 `jobId`。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `prompt` | string | 是 | 任务内容 |
| `cwd` | string | 是 | 绝对路径，必须在允许的根目录之内 |
| `sandbox` | `read-only` \| `workspace-write` | 否 | 默认 `read-only`。**不接受** `danger-full-access`，传入即报错 |
| `model` | string | 否 | 默认取环境变量 `CODEX_BRIDGE_MODEL`，再无则 `gpt-6.2-sol` |
| `sessionId` | string | 否 | 传入时表示在该会话上继续（resume），否则新开会话 |
| `timeoutSec` | number | 否 | 默认 1800，上限 3600；超时终止整个进程树并标记 `timeout` |

返回：`{ jobId, status: "running" }`

### `codex_job`
查询任务。参数 `jobId`；可选 `tail`（返回日志末尾多少字符，默认 4000）。

返回：
```
{ jobId, status: "running" | "succeeded" | "failed" | "timeout" | "cancelled",
  sessionId, startedAt, finishedAt, durationSec, exitCode,
  finalMessage,      // Codex 最终回复全文（超过 20000 字符截断并注明）
  changedFiles,      // cwd 是 git 仓库时：任务前后 git status --porcelain 的差异
  logTail,           // 事件流 / stderr 末尾
  logPath }          // 完整日志文件路径
```

### `codex_run`
同步便捷版：参数同 `codex_start`，内部启动后等待完成再返回 `codex_job` 的结果；默认 `timeoutSec` 300。适合只读小查询。

### `codex_cancel`
参数 `jobId`，终止进程树（Windows 用 `taskkill /T /F`），状态记为 `cancelled`。

### `codex_list`
列出最近 24 小时的任务（jobId、状态、cwd、开始时间、提示词前 80 字）。

## 安全约束（必须做到）

1. **目录白名单**：环境变量 `CODEX_BRIDGE_ALLOWED_ROOTS`（多个用 `;` 分隔），未设置时拒绝所有请求。`cwd` 先取真实路径（解析符号链接、`..`），在 Windows 上不区分大小写比较，必须等于或位于某个根目录之下。
2. **沙箱**：只允许 `read-only`、`workspace-write`；永不传 `danger-full-access`，也不提供任何透传任意 CLI 参数的入口。
3. **不放宽 Codex 自身配置**：除上述沙箱、模型、审批策略、工作目录外，不覆盖用户 `config.toml` 的其他设置。
4. **stdout 只给 MCP 协议用**：所有日志写 stderr 和日志文件，绝不 `console.log` 到 stdout。
5. **日志**：写到 `%LOCALAPPDATA%\codex-bridge\logs\<jobId>.log`，保留 7 天自动清理；日志里不记录环境变量和任何令牌。
6. **并发**：同时最多 2 个运行中的任务，超出直接报错（不排队）。同一 `cwd` 同时只允许 1 个 `workspace-write` 任务。

## Windows 细节

- Codex 可执行文件路径取环境变量 `CODEX_BIN`，默认 `codex`。`.cmd` 文件不能直接 `spawn`，需正确处理（例如解析到它调用的 node 脚本，或使用 `shell: true` 且只传固定参数、提示词走 stdin）。
- 路径、提示词、输出含中文：全程 UTF-8；子进程环境保证不出现乱码。
- 终止任务要连带子进程一起结束。

## Claude 桌面应用配置（写进 README）

```json
"codex": {
  "command": "node",
  "args": ["D:\\AICRM\\sales buddy\\tools\\codex-bridge\\server.mjs"],
  "env": {
    "CODEX_BIN": "C:\\Users\\汗滴禾下土\\AppData\\Roaming\\npm\\codex.cmd",
    "CODEX_BRIDGE_ALLOWED_ROOTS": "D:\\AICRM\\sales buddy",
    "CODEX_BRIDGE_MODEL": "gpt-6.2-sol"
  }
}
```

## 测试（`npm run bridge:test`）

用一个假的 codex 脚本（通过 `CODEX_BIN` 指向它）模拟：正常完成、失败退出、长时间运行、输出中文、返回会话 ID。至少覆盖：
1. `cwd` 不在白名单、使用 `..` 绕出白名单、白名单未设置 → 拒绝；
2. 传 `danger-full-access` → 拒绝；
3. 正常任务：`codex_start` → `codex_job` 轮询到 `succeeded`，拿到 `finalMessage` 与 `sessionId`；
4. 传 `sessionId` 时调用的是 resume；
5. 超时与 `codex_cancel` 能结束进程树，状态正确；
6. 并发超过 2 个时报错；
7. stdout 上除 MCP 协议消息外没有任何输出；
8. 中文提示词与中文路径不乱码。

## 完成标准

- `npm run bridge:test` 全部通过；`npm run check` 不因本任务新增报错。
- 用真实 Codex 手动验证一次：在 `D:\AICRM\sales buddy` 下 `read-only` 执行“告诉我当前 git 分支和最近一次提交”，结果写进 README 的“验证记录”。
- 单独一个提交，提交信息以 `feat(tools): codex-bridge` 开头；**不要推送**，完成后汇报改动文件和测试结果。
