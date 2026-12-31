# ContentStudio as a bidirectional agent integration

Status: independent candidate, not yet exposed in the installed app.

ContentStudio owns its operations data, approval, workflow services, local
storage and OpenCLI bridge. The reasoning engine is interchangeable:
AGY, Codex, WorkBuddy Code, an existing compatible external MCP client, or
Qianzhi Harness. Internal agents and existing workflows remain until each
business path has a verified replacement. Do not give an external agent
the raw browser bridge, credentials, arbitrary shell, or unrestricted DB.

## First slice: cached operations summary

The official MCP TypeScript SDK v2.6.0 provides stdio service, both modern
2026-07-28 and legacy 2025-era client handshakes. The sole initial tool is
`ops_read_summary`; it does not refresh anything. The host's existing
`getMultiOverview()` is the authoritative source; the broker projects
only numeric per-platform counts, metric unit, cached status and timestamp.
Missing cached data remains null; different metric units are not summed.
No account identifiers, titles, URLs, raw platform payloads, browser cookies,
authorization details or error text are supplied. The user decides which
platforms the agent receives.

A trusted ContentStudio controller must issue an explicit, scoped one-time
enrollment (short-lived bearer grant with a bounded number of read calls).
The token is held only by the authorized MCP adapter; the host can revoke it
and shuts down the loopback listener. It is not proof of process identity
or an OS sandbox. No user-facing grant creation UI or production listener
startup exists yet. Do not persist grant in project files or global client
configs, log it, include it in prompts/CLI command lines, or allow a remote
browser to invoke the broker. The adapter sends only to its fixed loopback
endpoint, does not access files/SQLite/browser directly, and fails closed
when no authorized host is available. User account/provider credentials
are handled by each vendor outside the MCP protocol.

Run `node app/scripts/ops-mcp-check.mjs` from the repository for isolated
official client/server conformance with actual host synthetic SQLite data.
No model calls or OpenCLI activity. The test covers both protocol eras,
scope, denial, expiration, revocation, call limit, and no data writes.
This is not an actual vendor CLI or production acceptance.

## Subsequent slices (not implemented yet)

1. Product UI controls external-client sharing (default off), selected
   platforms, scope, duration, connection/revocation and test-object-only
   setup; internal CLI integration uses isolated per-run tool configuration.
   Verify official vendor-specific config, user consent and credential
   isolation. Never reuse global agent permissions or assume cwd is a sandbox.
2. Expose `ops_sync_start` and scoped status/receipt. The actual WeChat
   full-sync and six-platform multi-sync are separate host workflows. A
   coordinator must call the existing services, combine per-source outcomes,
   preserve existing dedupe and not mark a partial failure successful.
   Only after user approves the precise scope and refresh operation; no
   automatic browser login, publish or write to live platform. Require
   durable idempotency, single-flight per operation, ownership and replay
   safety; test with synthetic bridge and host DB before real read refresh.
3. Add separately scoped content query, draft/selection/workflow tools,
   retaining deterministic host flows. Creation/editing/deletion/publishing
   require distinct human consent, forbid automatic destructive actions.
4. Normalize vendor public text increments, tool call lifecycle, progress,
   supported reasoning summaries and terminal state into the conversation UI.
   No raw hidden reasoning or invented progress; avoid displaying raw
   tool credentials or untrusted markup. Cancel only the bound current run.

External Agent -> ContentStudio MCP -> explicit scoped host tool -> existing
service; ContentStudio -> selected Agent/CLI -> same MCP tool. No duplicate
implementation of platform scraping. Release and installed hotpatch only
after host/user/UI boundaries and actual client interaction pass.

### Real native CLI discovery probe (H, 2026-12-31)

Separate `app/scripts/ops-native-cli-check.mjs` requires
`CONTENTSTUDIO_NATIVE_CLI_FIXTURE=SYNTHETIC-MCP-NO-MODEL` plus explicitly
selected fixture CLI paths. It builds disposable HOME/config/workspace and
SQLite records; no existing client profile, account credentials or model
turn is used. On H, actual desktop-bundled Codex app-server discovered
the tool and called it directly, returning 137 reads and 43 followers, with
exactly one host tool call. Actual AGY listed the configured stdio entry as
enabled; actual WorkBuddy Code listed the entry as Connected using its
isolated CODEBUDDY_CONFIG_DIR. These last two results are discovery/connection
evidence, not proof of a model choosing or invoking the tool. No actual
OpenCLI refresh or real account data was used. Real vendor agent-driven
calls and active refresh need separate scoped acceptance and user consent.

### Scoped OpenCLI sync candidate (2026-12-31)

The new `ops_sync_start` / `ops_sync_status` tools appear only when the
MCP adapter receives a distinct explicit single-operation sync grant. The
grant's selected platforms are fixed by the host; the model supplies no
platform, account, URL, arbitrary command or host job ID. Revoking before
claim prevents dispatch; revoking after durable claim invalidates future
calls but cannot undo an in-flight browser operation. The host persists
the operation and claims it before requesting the existing six-platform
service; repeated calls return its receipt. If dispatch/result is uncertain,
no automatic replay is attempted and new sync ops remain blocked until a
trusted reconciliation workflow exists.

The strict host adapter uses the existing multi-platform/OpenCLI service,
with exact response scope, no bridge redirects, no active-job adoption,
no automatic changes to account configuration, status per source,
and no raw error or browser data exposed to the MCP client. Partial success
is explicit. The existing UI's default behavior is not changed. WeChat
full-sync is a separate path and remains unimplemented here; before live
activation add authoritative selected account/profile binding, real host
consent UI, cross-process/scheduler coordination and unknown-operation
manual reconciliation. This candidate does not expose grant creation through
an ordinary HTTP route or enable real OpenCLI use by default.

`app/scripts/ops-sync-mcp-check.mjs` bridges the official MCP stdio client
through the actual host multi-platform service to a synthetic local HTTP
bridge and real disposable SQLite. It verifies the scoped request, saved
cache, partial failure, read-grant denial, revoked/expired approval, one
physical dispatch despite repeat requests, cross-platform response rejection,
durable unknown no-replay and blocking subsequent requests. No real browser,
model, account credentials or production database is used.

### Published-only content metadata

The optional `ops_list_recent_posts` tool uses an explicit additional
`includePosts` read grant (default false) and adapter option. Only published
records within the grant's platforms and 1–20 result limit can be returned;
titles are marked as untrusted data. No private/draft content, full text,
URL, account identifier, raw metadata or credentials are returned. A client
claiming the option cannot bypass the broker grant. Synthetic host DB tests
check unauthorized option, cross-platform query, draft/private filtering,
and no raw data leakage. The sync and original read suites still pass.

Native sync follow-up on hqhsec: with explicit
`CONTENTSTUDIO_NATIVE_SYNC_FIXTURE=SYNTHETIC-OPENCLI-BRIDGE`, the actual
Codex app-server discovered `ops_sync_start` and `ops_sync_status` and
invoked both directly (no model turn). One physical synthetic bridge request
was made for douyin, the isolated host cache stored 81 views, and repeat start
returned the same receipt without a second bridge request. This verifies
actual Codex MCP client -> actual product tool/service -> synthetic bridge
-> actual host DB, not a real browser/account refresh.
