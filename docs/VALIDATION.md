# 验证记录

日期：2026-12-18。这份记录区分已经实测的行为、仅由单元测试覆盖的行为，以及尚未验证的部分。

## 结果一览

| 检查 | 结果 |
| --- | --- |
| 单元/契约测试 | 8/8 通过（约 0.26 s）。测试直接调用工具处理函数、校验器、存储，以及一个小型 DSH ToolDefinition 契约夹具。 |
| 隔离安装 | 通过。用 DSH 自带 CLI 在新建的 `headless` profile 安装了本插件 tarball；`dsh --profile headless --help` 返回 0。验证没有改 `desktop` profile。 |
| 真实宿主装载 | 通过。真实启动 `dsh headless` 后，会话的 `request/header` 工具表包含 `handoff_read` 和 `handoff_write`，并带有完整的描述和参数 schema。 |
| 模型发起的完整工具往返 | **未验证**。该验证环境没有 provider 凭据；请求以 `MISSING_CREDENTIAL` 失败，未产生模型输出、工具调用、写卡或回读。 |

## 1. 自动测试

运行环境：Windows，DSH `0.3.0-rc.4`，其 Electron 内置 Node.js `v24.22.3`。命令：

```sh
node --test test/*.test.js
```

8 个测试全部通过，0 失败、0 跳过：

1. `create, persist and render a full card`：创建、修订号、证据入口、当前卡与历史 Markdown 和 JSON 的往返。
2. `all required reasoning sections and the verified-evidence rule are enforced`：必填字段、状态枚举、`verified` 必须有证据、输入限制。
3. `constraints are inherited verbatim and only explicit revocation retires them`：硬约束逐字继承，显式撤回留原因，历史保留。
4. `stale writes are refused without changing the committed card`：过期 `expectedRevision` 被拒，已提交卡不变。
5. `two simultaneous writes at the same expected revision: exactly one wins`：同一 revision 并发写入只成功一个。
6. `missing cards, historical reads, malformed state and no-workspace messages`：无卡、旧版本读取、损坏状态和没有工作区时的明确错误。
7. `DSH raw ToolDefinition contract: registration, cwd resolution, output rendering`：用小型契约夹具验证注册对象的形状、工作目录解析和 `output.render`；**这不是一次真实宿主里的模型调用**。
8. `DSH schemas stay inside the enforced JSON Schema keyword subset`：参数/输出 schema 只使用 DSH 的窄 JSON Schema 子集接受的字段。

测试覆盖的是插件的确定性不变量，而不是语言模型写出的卡是否正确、完整或有用。

## 2. 打包与隔离安装

用 `pnpm pack` 产生 `dsh-handoff-card-0.1.0.tgz`，安装前检查 tarball 包含 `index.js`、`lib/`、`test/`、`docs/`、`locale/`、`cordis.patch.yml` 和说明文件。

安装目标是一个为验证新建的 headless profile；没有改动或重启正在承载本对话的 `desktop` profile。由于该环境 PATH 上没有 pnpm，安装使用了一个只在验证命令中前置的 pnpm 路径垫片，然后运行 DSH CLI 的 `plugin --profile headless add <tarball 绝对路径>`。DSH 写入 profile 的依赖和 `bundles` 列表，随后 CLI 能读取该 profile；这只证明本机安装流程，不代替对其它 DSH 版本或操作系统的验证。

## 3. 真实 DSH 启动与工具注册

在单独的临时工作区启动真实 DSH headless（`--permission-mode workspace-write --approval-policy never --json -`），把一次让模型读取、写卡、再读取的提示从 stdin 传入。进程退出码为 1，原因是 provider 凭据缺失，不是插件加载失败：

```text
dsh: MISSING_CREDENTIAL: llm-deepseek: no API key for provider route "deepseek-official"; store DEEPSEEK_API_KEY through the credentials service (the web Models page writes it), or export DEEPSEEK_API_KEY in the launching environment
```

解压该会话的日志（`request/header`，事件 `seq:12`）后，工具名列表确实为：

```text
apply_patch, create_goal, edit, get_goal, glob, grep, handoff_read, handoff_write, job_kill, job_list, job_output, list_agents, pwsh, read, read_image, send_message, skill, subagent, subagent_fork, todo_write, update_goal, wait_agent, web_fetch, workflow, write
```

其中 `handoff_read` 与 `handoff_write` 带有预期描述、必填参数和窄 JSON Schema；紧接的请求上下文记录了 `provider: deepseek-official`、`contextWindow: 1048576`。随后日志记录的是 `assistant/attempt` 中的错误与 `turn/end`，**没有** `tool/call` 或 `tool/result`。因此可以确认宿主启动并注册了两个工具，不能确认一次模型→工具→模型往返，也没有在建卡后由模型回读。

交付前，把最终 tarball 重新安装到一个全新重建的 headless profile 后又启动了一次（会话 `session-614090ef-d27e-4c91-a4fe-53ffe1e707a1`）：同一事件的工具表仍含两个 handoff 工具，随后仍以 `MISSING_CREDENTIAL` 结束，没有 `tool/call`。

## 4. 尚未验证的范围

- 未做需要可用模型凭据的端到端交互；没有把手工/单元测试调用冒充模型调用。
- 只在 Windows 的 DSH `0.3.0-rc.4` 上启动过；未在 macOS、Linux 或其它 DSH 版本上实测。
- 未做断电/杀进程故障注入；已有测试覆盖正确性路径上的过期写入、并发仲裁和损坏 JSON，但 30 秒过期锁接管与三文件写入中途崩溃只是按设计容错，未由故障注入证明。
- 未做大规模压力或长期性能测试，也未证明接续卡在所有任务上优于上下文压缩。此前 n=1 的 77/80 对 79/80 是另一个自然语言交接流程的试点，不是本插件对压缩插件的性能证据。

## 5. 配好模型凭据后的端到端复核

在 DSH 的正常凭据入口配置好模型，再把本 tarball 安装到一个测试 profile；不要为了测试把密钥写进卡片、仓库或命令输出。新会话先让模型 `handoff_read`，以 `expectedRevision: 0` `handoff_write` 一张含至少一条 `verified` 说法的卡，再 `handoff_read` 且只凭返回的工具结果确认修订号和硬约束原文。这条真实模型工具往返是本版本尚未补齐的一项验证。
