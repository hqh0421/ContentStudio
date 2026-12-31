# CLI chat durable host binding (candidate)

## Actual host paths audited

- `server.js /api/brain/cli-chat` appends the user message, starts the runner,
  then appends the assistant message and binds it. A dispatch can therefore
  precede a durable assistant binding. Missing conversation IDs currently fall
  back to the main conversation; the new binding must not do that.
- `runner.js bindJobToChatMessage` holds a mutable in-memory association.
  `finishJob` guards the runner status using a SQL condition, but calls
  `syncBoundChatMessage` with incoming terminal metadata even when the guarded
  update affected zero rows. Late callbacks can therefore disagree with the
  durable runner status. `appendJobLog` still appends raw output independent of
  the terminal transition. The existing runner job endpoint returns the raw
  row; neither it nor legacy extraction is a safe public timeline endpoint.
- `brain.js deleteConversation` rejects running tasks or linked running CLI
  jobs, then performs native cleanup and deletes local messages and conversation.
  It does not automatically cancel a remote operation or reconcile an unknown
  terminal result. Its existing behavior is not replaced here.

## Explicit candidate

The new module takes the actual host SQLite connection as a dependency. No
production startup or existing route imports it. Explicit construction creates
two candidate tables and narrowly scoped lifecycle triggers; this is **not a
production migration**. Before constructing against persistent data, review
the migration, old writer coexistence, cleanup/retention and authenticated
owner lifecycle.

A trusted host enrolls a resolved account/conversation lifetime with a new
generation, then atomically reserves an actual runner job and assistant message
plus immutable operation binding. This precedes any vendor dispatch; user
message and attachment handling still need to be joined to the real route
transaction. Claiming is a separate durable single-winner transaction; starting
a provider is only permitted for the caller receiving `dispatch=true`.
No dispatch, vendor auth, or native CLI is implemented by the store.

The trusted host passes an already-validated public projection and exact
binding to the terminal transition; the first terminal state wins. Runner row,
assistant content/payload, and binding are updated atomically, with rollback
on any failed step. A lost process owner may explicitly be marked unknown;
reopening does not re-claim or retry. Cancellation is local observation, not
vendor cancellation. Unknown is distinct from failure/success and cannot be
automatically replayed. The current UI must be updated to render these
semantics before any switch. Usage is not a billing receipt.

Scope checks include account ID, conversation lifetime/generation, job ID,
message identity, operation ID and the actual runner/message state. Ordinary
deletion, membership field changes and movement/identity mutations revoke the
candidate binding; even restoring those fields does not revive it. Retained
candidate tombstones contain no answer or prompt. The existing job table
still holds the user prompt and legacy logs; complete native/session and
local deletion policy and bounded tombstone cleanup remain outstanding.
This does not defend against an owner with arbitrary SQL or schema changes,
INSERT OR REPLACE variants that bypass lifecycle triggers, or other legacy
writers. Legacy routes do not participate in candidate claim or terminal CAS,
so mixing the two in production is unsafe. Account IDs and generations are
not credentials, and no public authority/grant endpoint is introduced.
The registry's process-local references stay on the trusted host; durable
identity metadata and public projection cannot substitute for the user's
actual authorization or the OS process permission boundary.

## Verification

`node app/scripts/cli-chat-durable-binding-check.mjs` creates a disposable
real ContentStudio database and uses actual product schema and the actual
conversation deletion method. Two separate Node processes contend on a claim;
only one may dispatch. A separate isolated Node child emits a synthetic public
result through the existing timeline registry. Tests cover atomic reservation
and terminal rollback, invalid identity, cancellation/late close, reopen and
unknown non-replay, ownership/identity ABA and deletion. No network, vendor
CLI, model or account is used. Windows regression is still required.
