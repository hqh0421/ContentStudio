# Public CLI event projection (candidate)

This module is a one-shot, per-job in-memory adapter. It is not connected to
the live runner, database, HTTP/SSE endpoints or chat UI. It does not launch a
CLI and is not a grant, sandbox, or secret detector.

- AGY: parse public response increments, coarse tool lifecycle, and explicit
  result status. Source: [official headless reference](https://antigravity.google/docs/cli/headless/).
- Codex: reconcile public agent-message snapshots by item identity; report
  coarse tool lifecycle; distinguish completed and failed turns. Source:
  [official exec event schema](https://github.com/openai/codex/blob/main/codex-rs/exec/src/exec_events.rs).
- WorkBuddy Code: public assistant messages and final result; the strictly
  typed partial-text branch is a candidate until its exact installed CLI and
  flag are verified in an isolated real fixture. Source:
  [official headless reference](https://www.codebuddy.cn/docs/cli/headless).
  Do not treat background task updates as a completed turn.

A host should bind a timeline to an authorized current job before feeding
stdout. Emit only coarse lifecycle, explicit public message text and numeric
terminal usage. Never forward reasoning/thinking content, tool input/output,
raw errors/stderr, command lines, session IDs or paths to this public timeline.
Public answer text is untrusted and may itself contain sensitive content:
render as text, apply the product's separate data policy, and never treat it
as instructions or trusted HTML. The existing runner's raw job logs and
storage are NOT changed by this module.

All three use bounded UTF-8 NDJSON parsing. Malformed structured output,
duplicate/missing terminal evidence, and unexpected additional one-shot turns
cannot yield successful completion. A success additionally requires process
exit 0 and a non-empty final public answer. Nonzero exit and explicit provider
failure are failures; local cancellation is not a verified provider
cancellation. Display truncation is explicit, even if the provider succeeds.
Numeric usage is a vendor terminal snapshot; it is not a per-run charge
receipt. Do not sum step usage and terminal usage or infer credits.

On a reconnect, the snapshot's answer and state are authoritative as of its
sequence. Its bounded event list is for the activity display; do not append
old text deltas to that same full snapshot. Subsequent events with higher
sequence numbers may update the live view. A gap or a future cursor requests
reset; this does not provide durable storage or cross-process resume.

Run `node app/scripts/cli-public-timeline-check.mjs`. The check uses synthetic
vendor events plus an actual isolated Node child pipe. It does not use real
model turns, credentials, billing or account data. Windows/real vendor
compatibility, host integration, authorization and UI cancellation semantics
remain separate acceptance gates.
