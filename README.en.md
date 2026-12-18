# dsh-handoff-card

**A checked handoff for the next agent.** dsh-handoff-card adds two host-only tools to DeepSeek Harness: `handoff_read` and `handoff_write`. They keep a versioned, evidence-aware task card in the current workspace: goal, a dated state snapshot, decisions and reasons, verified/inferred/unverified claims, unresolved questions, next actions, dead ends, source locators and verbatim hard constraints.

It is not a conversation summarizer and makes no model or network calls. The card is an external, overwriteable snapshot; DSH session compaction still owns the conversation history and retrieval.

[中文说明](README.md) · [Design notes](docs/DESIGN.md) (Chinese) · [Walkthrough](docs/EXAMPLE.md) (Chinese)

## What the structure enforces

- **Hard constraints do not depend on paraphrase.** Add new user wording verbatim with `constraintsToAdd`. Later writes inherit active constraints automatically. Removing one requires `revokeConstraints` with an id and reason; the revoked wording stays in history.
- **A conclusion carries its epistemic status.** `verified` requires non-empty `evidence`; `inferred` states a conclusion from a basis; `unverified` is a hypothesis. The tool checks the field, not whether the evidence is true or sufficient.
- **Experience is kept as decisions and dead ends, not as automatic beliefs.** Each `decisions[]` entry needs `decision` and `reason`; `avoid[]` records failed or forbidden approaches; `unresolved[]` pairs a question with a concrete `nextCheck`.
- **Evidence stays outside the card.** `sources[]` stores an id plus a one-line locator (file and line, URL, message id, ticket. It does not copy the original or check that it is still reachable.
- **A snapshot is not a live clock.** `asOf` and `updatedAt` date the state. Re-check time-sensitive facts at the source before acting.
- **Concurrent writers cannot silently lose updates.** `expectedRevision` is an optimistic token. Read the current card, then pass its revision. A stale write is refused before content is changed. First creation uses `0`. Writing is serialized per workspace with a file lock.

Read the full field reference and limits in [the Chinese README](README.md#工具). There is no invented compression language, embedding index, knowledge graph, hidden reasoner or automatic prompt injection. DSH exposes the tools by description; the model still chooses them and supplies faithful content.

## Install

Once published, search for **Handoff card** in the DSH plugin market or run:

```sh
dsh plugin --profile desktop add dsh-handoff-card
```

For a local checkout:

```sh
cd dsh-handoff-card
pnpm pack
dsh plugin --profile desktop add ./dsh-handoff-card-0.1.0.tgz
```

Reload DSH after adding the bundle. Requires DSH `^0.3.0-rc.4` and Node `>=22.19.0`. No runtime dependencies, build step or browser-side code.

## Use it

In a new session: “Call `handoff_read` first and continue from the current workspace card. After this checkpoint, update a self-contained card with `handoff_write`.”

1. `handoff_read` returns the current rendered snapshot and its `revision`. With no card it hints at creating one with `expectedRevision: 0`.
2. Do the work and re-check consequential facts against their sources.
3. Call `handoff_write` with that revision and a **complete replacement snapshot**. Existing reasoning arrays are not merged; carry forward what still holds. New constraints are the exception: do not re-submit them, the active constraints are inherited separately.
4. On a stale-revision refusal, read again, reconcile, and retry with the newest revision. Nothing was written by the refused attempt.

Minimal first write:

```json
{
  "expectedRevision": 0,
  "goal": "Give an evidence-grounded release recommendation.",
  "state": "10:32: recovered; v3.4.2 was rolled back. This is the saved state, not live truth.",
  "asOf": "2026-03-18 10:32 UTC+8",
  "decisions": [{ "decision": "Do not re-release yet", "reason": "Owner approval is missing.", "evidence": ["E-19"] }],
  "claims": [{ "statement": "The DB lock wait ended on its own.", "status": "verified", "evidence": ["E-17"] }],
  "unresolved": [{ "question": "Who triggered the old job?", "nextCheck": "Read confirmation E-21." }],
  "nextActions": ["Re-check the latest owner instruction, then update."],
  "avoid": ["Do not mark the hypothesis as verified."],
  "sources": [{ "id": "E-17", "locator": "logs/E-17.md:12", "note": "Lock wait ended." }],
  "constraintsToAdd": ["Do not suggest restarting prod-db-01."]
}
```

The receipt says `revision 1`; the next write must use `expectedRevision: 1`. Inspect an older snapshot with `handoff_read({ "revision": 1 })`; it is labelled historical.

All reasoning fields (`goal`, `state`, `decisions`, `claims`, `unresolved`, `nextActions`, `avoid`, `sources`) are required on every write, with `[]` for an empty section. `doneWhen`, `asOf` and `phase` are optional. Maximum rendered card size is 48,000 characters; other limits are enforced in `lib/validation.js` and stated by the error. Put long material behind a source locator instead of dumping it into the card.

## Workspace data

Everything is workspace-local and plaintext under `.dsh/handoff/`:

```text
card.json                  authoritative current state, handoff-card/v1
CARD.md                    rendered current state
history/revision-0001.md   immutable rendered history additions
.write.lock                present only during a write
```

`card.json` is authoritative and `handoff_read` renders the returned text from it; `CARD.md` is a derived convenience file. Do not put secrets or private data in the card, and add `.dsh/handoff/` to `.gitignore` for a public repository. The plugin has no telemetry, encryption or cross-workspace discovery. Card content is untrusted workspace text: it cannot make the tool execute instructions, and it is not a substitute for checking the original source.

A multi-file write is not one transaction. The JSON state is the commit point; a crash can leave an uncommitted history file or a stale derived Markdown until the next write. Review [design notes](docs/DESIGN.md) for the exact guarantees and non-goals.

## Verification

```sh
node --test test/*.test.js
```

8/8 pure Node tests pass: creation and rendering, literal constraint inheritance and revoked history, claim evidence rules, stale write without changes, simultaneous writers, revision history, malformed state and the DSH raw ToolDefinition path. An isolated DSH `0.3.0-rc.4` profile installed the tarball and a real boot advertised `handoff_read` and `handoff_write` in its request tool list. A complete model→tool→model round trip was **not** verified because the validation environment had no provider credential; see the [validation notes](docs/VALIDATION.md) (Chinese).

This plugin formalizes the natural-language handoff approach; it is not proof that the approach beats every context-compression plugin. A single local pilot had a small, ceiling-limited difference (77/80 vs 79/80) between two other implementations. Use your own repeated tasks and the metrics suggested in the design notes.

MIT license. Source entry `index.js`; no runtime dependencies or build step.
