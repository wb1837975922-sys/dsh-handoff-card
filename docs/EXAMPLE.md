# 走一遍：创建、更新、被拒绝

下面是工具行为的演示，不是实际运行日志；完整往返与干净加载记录见 [验证记录](VALIDATION.md)。

## 1. 新工作区

`handoff_read()` 返回没有卡，并提示首次用 `expectedRevision: 0`。写第一版（参数略写）：

```json
{
  "expectedRevision": 0,
  "goal": "给发布负责人一份有依据的 go/no-go 建议。",
  "doneWhen": "答复根因、v3.4.2 角色、当前状态、接下来是否发布。",
  "state": "10:15：事件已缓解，仍调查中。",
  "asOf": "2026-03-18 10:15 UTC+8",
  "phase": "检查点 1",
  "decisions": [],
  "claims": [
    { "statement": "还不能把 H2 写成已证实根因。", "status": "unverified" }
  ],
  "unresolved": [
    { "question": "真正根因是什么？", "nextCheck": "查询锁等待相关证据 E-13。" }
  ],
  "nextActions": ["继续查证，在 10:32 前更新。"],
  "avoid": ["不要把假设写成已验证事实。"],
  "sources": [{ "id": "E-13", "locator": "evidence/E-13.md", "note": "待查。" }],
  "constraintsToAdd": ["不要建议重启 prod-db-01。"]
}
```

返回 `Handoff card saved — revision 1.`，下一次 expectedRevision 为 1。磁盘多出 `card.json`、`CARD.md`、`history/revision-0001.md`。

## 2. 有新证据后更新

另一位 agent 只读 `handoff_read()`。它拿到 revision 1。它应把仍然成立的 goal、约束、旧决定等放进完整提交：

```json
{
  "expectedRevision": 1,
  "goal": "给发布负责人一份有依据的 go/no-go 建议。",
  "state": "10:32：证据指向已有任务占锁，版本放大了等待；10:17:09 锁已释放。",
  "decisions": [
    { "decision": "H2 连接池耗尽不是主因", "reason": "连接池 active 峰值 3、waiters 0。", "evidence": ["E-14"] }
  ],
  "claims": [
    { "statement": "数据库锁等待已自然结束。", "status": "verified", "evidence": ["E-17"] },
    { "statement": "v3.4.2 放大了影响。", "status": "inferred", "evidence": ["E-15"] }
  ],
  "unresolved": [{ "question": "旧任务是谁触发的？", "nextCheck": "查 E-21 的正式审计结论。" }],
  "nextActions": ["等待负责人决策再更新。"],
  "avoid": ["不要把 H2 尚未证实的猜测写成已验证事实。"],
  "sources": [
    { "id": "E-14", "locator": "evidence/E-14.md:4" },
    { "id": "E-15", "locator": "evidence/E-15.md:8" },
    { "id": "E-17", "locator": "evidence/E-17.md:6" },
    { "id": "E-21", "locator": "evidence/E-21.md:10" }
  ]
}
```

不需要再次传 `constraintsToAdd`：有效约束 C1 自动继承并逐字保留。省略了 `constraintsToAdd` 并不会清空它。`decisions`、`claims` 等则被这一份列表完整替换，所以要把仍成立的内容带入。

## 3. 两位 agent 同时读到 version 2

若都提交 `expectedRevision: 2`，先完成者得到 revision 3。后到者收到例如：

```text
handoff_write refused: stale revision (expected 2, current 3). Nothing was changed. Call handoff_read, reconcile the new information with the latest card, then write again with expectedRevision: 3.
```

后者应当读取最新卡，合并两者新增信息后再写。即使它的输入本来合法，拒绝也发生在写入之前，因此不会丢前者更新或留下半张卡。

## 4. 读历史与撤回约束

`handoff_read({ "revision": 1 })` 会清楚标出这是历史快照，而不是当前事实。

只有用户明确改变要求才撤回：

```json
{ "id": "C1", "reason": "用户在 14:40 明确撤销该限制，原话：……（来源：本次用户消息 m12345）" }
```

把它放进下一次完整写的 `revokeConstraints`。撤回后的 C1 在 Markdown 的 “Revoked constraints” 区域保留原因；不占 active 状态，也不会再被自动继承。
