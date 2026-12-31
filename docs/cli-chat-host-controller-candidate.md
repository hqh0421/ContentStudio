# CLI chat internal host controller (candidate)

This is the first composed host slice: actual durable chat binding + public
event registry + exact child lifecycle. It is not attached to the existing
production runner, routes, browser, vendor CLI or MCP grants. There is no
default executable, model, shell command, or user-supplied spawn path here.

The trusted caller must establish a current owner and conversation generation.
It supplies an internal authority resolver, the explicit candidate SQLite
store and registry, an already-authorized synchronous child factory, and
a stop callback for that exact child. These functions are not API inputs or
a substitute for OS isolation. The controller checks authority before any
reservation and again at claim, spawn, read, cancellation and terminal
reconciliation. A trusted host must invoke revoke/check on owner/session
lifecycle and a bounded timer; it does not independently know when a user's
authorization changes.

1. Reserve the actual assistant message, job and operation binding in SQLite.
2. Register an opaque per-job public projection; only the durable claim winner
   may call the supplied factory. Attach immediately to the new child in the
   same synchronous turn. The controller drains stderr without retaining it.
3. Accept only normalized public stdout events from the exact child. On close,
   validate the projection's terminal evidence and commit the terminal to the
   actual runner and message in one transaction. Do not expose a successful
   terminal or final answer without the matching durable state. A malformed
   cursor is rejected without changing the running job.
4. A cancellation commits locally before attempting to stop the exact child;
   later close cannot rewrite it. Revocation or expiry removes public access,
   fences interrupted work as unknown and attempts to stop the known child.
   An error with a live process ID is not proof of process termination. Errors
   in dispatch or persistence do not authorize automatic retry. If the database
   itself is unavailable, the existing durable claim remains fenced until a
   trusted host reconciles it; no success is recovered from raw logs.
5. A new process must not retry a previously claimed operation. Explicit
   reconciliation can mark a lost owner as unknown. There is no proof of
   upstream cancellation or a financial receipt.

The real child test uses only Node emitting canned JSON, not an AI vendor or
user account. It exercises denied authority before reserve and before spawn,
actual claim and successful reply persistence, missing terminal, nonexistent
executable, ambiguous factory exception, cancel/close, ownership revocation,
expiry, malformed cursor, stderr exclusion, and real SQLite write failure
(including failure to persist unknown; the retained claim blocks replay and
can be reconciled after reopening). Run
`node app/scripts/cli-chat-host-controller-check.mjs`.

Remaining integration: bind the real user's authority and enrolled CLI path,
prevent unsafe flags/unknown executable execution, isolate workspace and
dependencies, handle native session/attachments/user message transaction and
child-tree termination, migrate legacy writers and cancellation/raw-log
endpoints, implement bounded teardown/reconciliation and durable cleanup,
and add a front-end view of authorized public snapshots. An HTTP origin,
job ID, opaque object or conversation ID alone cannot authenticate a person.
No hidden reasoning is captured, and public answer text must be rendered as
untrusted plain text and pass separate data policy. No production migration is
installed by this candidate.
