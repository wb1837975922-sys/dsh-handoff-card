# Changelog

## 0.1.0 — 2026-12-18

- Initial release: `handoff_read` and `handoff_write` host tools.
- Per-workspace versioned JSON state plus current and historical Markdown snapshots.
- Append-only hard constraints with explicit, reasoned revocation.
- Required evidence for verified claims; separate inferred and unverified statuses.
- Optimistic concurrency and a workspace write lock; stale writes change nothing.
- Zero runtime dependencies; no network, model calls, telemetry or automatic prompt injection.
