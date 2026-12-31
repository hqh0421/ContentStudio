# Public CLI job registry (candidate)

A host-only, in-memory adapter above the public event projection. This is not
an HTTP endpoint, authentication mechanism, durable event store, native
sandbox, provider cancellation receipt, or production runner integration.
The app has not begun serving this data.

## Binding and retention

A trusted host must establish the user/session and the exact conversation
lifetime before allocating an opaque owner reference. Register a job with its
exact conversation generation, message ID, job ID, and provider. Separate
reader and writer references are unforgeable by serialized JSON in the same
process; they must never be returned to a browser or given to an agent. A
reading request must be resolved by the trusted host against the authenticated
owner, matching all those fields and the unique job epoch. A job ID or an epoch
alone is not authorization. Multiple sessions and conversation deletion /
recreation require explicit host lifecycle bindings. Same-origin HTTP is not
a substitute for this authority: the existing desktop launcher opens a browser
app window and does not independently establish a trusted human.

The projection listens only to the supplied child's stdout. The host must
bind the exact child immediately after spawn, before consuming data; direct
writer injection is rejected after child attachment. No command is launched
by the registry. Stderr and native session IDs are never passed to this
projection. The host remains responsible for draining stderr, redacting legacy
logs, process termination, native session persistence and provider accounting.

Successful terminal events require the projection's existing protocol evidence
and child exit 0. The first local terminal state is immutable; cancellation is
local, and later child close cannot turn it into success. Revocation/expiration
purges the reference and detaches the stdout listener; it does not kill or
cancel the CLI upstream. Retention uses a monotonic clock and bounded counts;
call sweep on a bounded host timer as well as on operations. Default owner
lifetime 30 min, active job limit 15 min, terminal retention 5 min, max 8
jobs, and owner expiration can shorten retention. Expiry removes the record;
it does not mean success, cancellation or replay permission. New registration
after expiry has a fresh epoch, and old handles/cursors cannot read it.
Snapshot answer and state are authoritative; old deltas aren't appended to it.
No crash recovery or durable accounting is claimed here.

## Integration gates

The current runner still binds messages late by job ID, stores raw output/logs,
and accepts AGY/Codex exit 0 without verified protocol terminal. Its existing
cancel/close race and legacy endpoints are outside this candidate. Before
switching the live path, use transactional durable job/owner/message identity,
real user authorization and revocation, safe CLI enrollment and OS permission
boundaries, explicit provider flags, a one-way public projection, terminal CAS
and reconciliation, and bounded polling/SSE with no raw logs as fallback.
No localhost route should confer access or issue grants solely using an origin
header, a job ID, or client-supplied ownership. Render untrusted answer text as
text, not HTML. Vendor usage snapshots are not settlement or billing receipts.

## Verification

Run `node app/scripts/cli-public-job-registry-check.mjs`. Tests exercise
cross-owner, generation, message, writer/reader and cursor mismatch, expiry,
revocation, job-ID reuse, limits, terminal races, synthetic child failures,
and a real isolated Node child pipe with Unicode text and stderr canary. No
vendor CLI is executed, no model is called, and no actual user data is read.
