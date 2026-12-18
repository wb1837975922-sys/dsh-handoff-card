# dsh-handoff-card

**给新 agent 一张可核对的交接班记录。** dsh-handoff-card 为 [DeepSeek Harness](https://github.com/deepseek-ai) 增加两个仅主机端工具：`handoff_read` 与 `handoff_write`，把工作区里的任务状态写成带版本、硬约束和证据身份的 Markdown 接续卡。

它不是聊天摘要器，也不调用模型。它保存的是一份**可覆盖更新、可回看旧版、可追到来源**的当前快照：目标、现在的事实、决定及理由、已验证/推断/待验证的说法、未解决问题、下一步、不要再做的事和原文入口。全量对话仍由 DSH 的会话与压缩机制管理。

[English](README.en.md) · [设计说明](docs/DESIGN.md) · [示例](docs/EXAMPLE.md)

## 为什么是接续卡

上下文压缩能把历史变短，但被压缩掉的东西不一定是下次开工最需要的东西。接续卡把**续接所需的最小充分集合**单独保存下来，并且让它有清楚的边界：

- **硬约束不靠复述。** 用户原话只增不改；工具自动逐字继承，显式撤回也要写原因并留历史。
- **说法和证据分开。** `verified` 必须给证据；`inferred` 是推论；`unverified` 是还待检验的假设。旧状态有时间戳，读到时被提醒不是实时真相。
- **经验是结构化的。** 决定带原因，走不通的路线放进 “不要再做”，待查问题必须写下能定案的检查。
- **能力边界是明说的。** 不把上下文变成自创语言、向量、知识图谱或自动推理机；它是一份可审计的自然语言工作记录。

## 安装

上架后可在 DSH 的插件市场搜索“任务接续卡”安装；包进入 npm 或目录索引后，也可在终端执行：

```sh
dsh plugin --profile desktop add dsh-handoff-card
```

安装后在 profile 的 bundles 中启用（`dsh plugin add` 通常会完成这一步），再重新加载 DSH。插件只注册主机工具，没有浏览器端 UI 或 npm 运行时依赖。

从本地 tarball 或源码安装（无需编译步骤）：

```sh
cd dsh-handoff-card
pnpm pack
dsh plugin --profile desktop add ./dsh-handoff-card-0.1.0.tgz
```

要求 DSH `^0.3.0-rc.4`、Node `>=22.19.0`。实际兼容范围见下方“验证”。

## 快速开始

安装并重新加载后，新会话里给出指令：

> 先用 `handoff_read` 接续当前工作区的任务。完成本检查点后，用 `handoff_write` 更新一张自包含的接续卡。

首次没有卡时，`handoff_read` 会提示用 `expectedRevision: 0` 创建。一个最小写入示例：

```json
{
  "expectedRevision": 0,
  "goal": "确认发布窗口是否仍然安全，并给出有证据的下一步建议。",
  "doneWhen": "建议写明根因、发布状态和接下来做不做。",
  "state": "10:32：事件已恢复，v3.4.2 已回滚。当前状态以本快照时间为准。",
  "asOf": "2026-03-18 10:32 UTC+8",
  "phase": "checkpoint-2",
  "decisions": [
    { "decision": "暂不重新发布 v3.4.3", "reason": "负责人尚未批准候选窗口。", "evidence": ["E-19"] }
  ],
  "claims": [
    { "statement": "数据库锁等待已自然结束。", "status": "verified", "evidence": ["E-17"] },
    { "statement": "连接池耗尽不是主因。", "status": "inferred", "evidence": ["E-14"] }
  ],
  "unresolved": [
    { "question": "旧调度任务由谁、为何触发？", "nextCheck": "向调度平台查该任务的触发审计 E-21。" }
  ],
  "nextActions": ["核对最新负责人指令，再更新卡。"],
  "avoid": ["不要把 H2 尚未证实的猜测写成已验证事实。"],
  "sources": [
    { "id": "E-17", "locator": "logs/E-17.md:12", "note": "锁等待自然终结。" },
    { "id": "E-21", "locator": "reports/confirmation.pdf 第 3 页", "note": "正式确认书。" }
  ],
  "constraintsToAdd": ["不要建议重启 prod-db-01。"]
}
```

下一位 agent 或压缩后的同一个 agent：

1. 先调用 `handoff_read`。有卡时读当前完整快照；返回的 `revision` 是下一次写入的 `expectedRevision`。
2. 把卡当作保存时的快照，不当作实时事实。影响判断的时间、状态和来源，按入口回查原文件或工具。
3. 在同一工作区调用 `handoff_write`，提交**完整的新快照**。旧 `decisions`、`claims`、`unresolved`、`nextActions`、`avoid`、`sources` 不会自动合并，仍成立的请带上，过时的删掉。
4. 若收到 stale revision 拒绝，重新 `handoff_read`，把新信息合并进最新卡，再用最新 revision 写。被拒写入不会改文件。
5. 需要审计旧断言时可 `handoff_read({ "revision": 2 })`。旧版只会作为历史快照返回。

`handoff_write` 成功后返回收据：新 revision、当前生效的约束编号、计数和文件路径。**不要猜**下一个 revision；用返回的 revision 或重新读取。

## 工具

### `handoff_read`

可选参数 `revision`（从 1 开始的整数）。省略读当前版；指定旧版会带 “Historical snapshot … NOT the current card” 警示。没有卡时给出创建提示。只读、不联网。

### `handoff_write`

创建第一版传 `expectedRevision: 0`，更新时传 `handoff_read` 返回的当前 `revision`。下列字段每次都要给出（`constraintsToAdd`、`revokeConstraints` 可省略）；空数组表示没有。

| 字段 | 含义 |
| --- | --- |
| `expectedRevision` | 乐观并发令牌。过期即拒绝，绝不静默覆盖别人的新卡。 |
| `goal` | 任务目标及验收标准。 |
| `state` / `asOf` / `phase` | 现在的状态与最近一次验证、状态观察时刻、检查点。`asOf`、`phase` 可选。 |
| `doneWhen` | 可选的完成定义。 |
| `decisions[]` | `decision` 和 `reason` 必填，可附 `evidence[]`。说清为什么这样做、排除了什么。 |
| `claims[]` | `statement` 与 `status`；状态只能是 `verified`、`inferred`、`unverified`。 |
| `unresolved[]` | `question` 与 `nextCheck`：还不知什么，下一步查什么能定案。 |
| `nextActions[]` | 按顺序的下一步。 |
| `avoid[]` | 失败路线、重复劳动和容易违规的动作。 |
| `sources[]` | `id` 与单行 `locator`，可附 `note`。只存回查入口，不复制原文；id 在同一张卡内唯一，如 `E-13`。 |
| `constraintsToAdd[]` | 只放**新的**用户硬约束，逐字照抄；旧的有效约束自动继承。 |
| `revokeConstraints[]` | 只在用户改变要求时用 `{ "id": "C2", "reason": "…" }` 显式撤回，撤回项留在历史里。 |

`verified` 必须有非空证据（引用 sources 的 id，或短直接观察）。证据存在不等于已被工具验证为真：插件不联网取证，也不判断推理是否成立。`inferred` 应带依据；`unverified` 没有证据也可，但不得写成已验证。请让人和 agent 在回查后作判断。

约束规则更严格：首次用 `constraintsToAdd` 保存原文；之后不必重复，现有有效约束自动逐字继承。不能通过省略或改写删除约束；重复添加、重新添加已撤回的原文、无理由撤回、撤回不存在的编号都会被拒绝。编号 `C1`、`C2`… 分配后不复用。

限制：全文渲染后至多 48,000 字符；`goal` 2,000、`state` 8,000、`decision` 700、`claim` 1,500；数组上限 `decisions` 30、`claims` 50、`unresolved` 30、`nextActions` 30、`avoid` 30、`sources` 50、`constraintsToAdd` 30；约束合计最多 120 条。其余边界见 `lib/validation.js`。超出时收到具体拒绝信息；把长材料留在来源里，卡中只留结论与入口。

## 文件与隐私

卡只属于当前工作区，位置如下：

```text
.dsh/handoff/
  card.json                      当前权威状态（JSON）
  CARD.md                        由状态派生的可读 Markdown
  history/revision-0001.md       每次成功写入的不可变历史
  .write.lock                    写入期间的临时锁文件
```

- `card.json` 是权威状态；`CARD.md` 每次由它重新渲染。审计请看历史版或 JSON，不要手改派生的当前 Markdown 期待它回写。
- 写入用临时文件再原子重命名，并用工作区内文件锁和乐观 revision；同时用同一 revision 写，至多一个成功。进程崩溃留下的过期锁在 30 秒后可被接管。
- 所有文件是工作区内的**明文**。不要把密码、token、密钥或不应落盘的敏感数据写进卡；若仓库会公开，考虑把 `.dsh/handoff/` 加进 `.gitignore`。插件不联网、不收集遥测、不加密。
- 只写 `workingDirectory.ensure(...)` 得到的工作区；不同工作区互不共享。它不会自动发现别的工作区的卡。
- 没有自动提示注入、后台任务或自动总结。模型需要根据工具说明选用 `handoff_read` / `handoff_write`；新会话第一条消息明确要求读取最可靠。
- 不保存完整原对话，不自动从旧卡推断哪条约束仍有效；这由写卡的模型对内容负责。工具只保证它被要求的机械不变量。

## 验证与已知限制

- 纯 Node 测试：`node --test test/*.test.js`（本次 8/8 通过），覆盖创建、渲染、约束逐字继承、撤回历史、证据校验、过期写入不改状态、并发写、损坏卡文件和 DSH 工具形状。
- 在隔离的 DSH `0.3.0-rc.4` profile 中从本 tarball 安装并真实启动：日志确认 `handoff_read` 与 `handoff_write` 被注册到请求工具表。模型→工具→模型的一次完整往返**尚未**验证（验证环境缺 provider 凭据）；细节见 [验证记录](docs/VALIDATION.md)。
- 这些测试只验证插件行为和协议不变量，**不**证明接续卡在所有任务上都优于上下文压缩。请按 [设计说明](docs/DESIGN.md) 的指标做自己的对照。
- v0.1 仅支持本地 host 工具；无浏览器 UI、跨工作区搜索、自动更新/迁移旧 schema、加密或远程存储。`card.json` 的格式版本为 `handoff-card/v1`。
- 本插件实现的是自然语言结构化的“任务接续卡 + 证据入口”，不是自创压缩语言，也没有隐藏的语义检索器。

## 开发

```sh
node --test test/*.test.js
```

入口 `index.js`；纯校验在 `lib/validation.js`；渲染与状态模型在 `lib/card.js`；文件与并发在 `lib/store.js`。无运行时依赖、无构建步骤。许可证 MIT。
