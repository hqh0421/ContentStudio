# Public CLI chat message renderer (candidate)

The existing `public/views/chat.js` renders legacy `cli_run` messages,
polls `/runner/jobs/:id` and exposes a raw-log button. Its status taxonomy
also maps unrecognized outcomes to "stopped". None of those legacy endpoints
or renderers is silently switched by this change.

The opt-in `mountPublicCliChatCandidate` module and scoped CSS can occupy
the assistant's existing `.brain-body` message area, once a trusted host
has resolved the user's exact job/conversation and authorized a public
snapshot stream. Mount one view for the authorized job epoch; remount on
a new authorized lifetime and dispose immediately on revoked access, not
as a fallback to old raw logs. The frontend is not an authorization mechanism.

- Show the selected engine, coarse public progress/tool events, and the
  authoritative answer snapshot. Never concatenate repeated deltas.
  Reject older/foreign epochs; reset bounded activity on reconnect and
  preserve the user's input focus.
- Completed requires both the durable completed state and explicit success
  terminal evidence. Failure, unknown and local cancellation are distinct;
  a local cancellation is **not** proof that the process tree or remote
  model stopped. A known durable terminal is immutable within its epoch.
- Stop calls the injected, later authorized cancellation handler only once
  while pending. A request receipt alone is not a terminal success. A
  failed request can be retried manually only after a fresh running state.
- Render answer and whitelisted progress via plain-text DOM operations;
  neither tool details nor hidden reasoning nor raw stderr is rendered.
  Numeric model usage is labeled as a report, not a billing receipt.
  Separate product data policy is still required for sensitive answer text.

The candidate is not imported by the live chat page; there is no new HTTP/SSE
route, no vendor account, and no production default or install change.
Future integration must use the durable host controller behind actual
authorization, remove access to legacy raw output for these runs, and keep
the existing app behavior until the real Windows entrypoint passes review.

Run `node app/scripts/cli-public-chat-ui-check.mjs` with installed Chromium
or on Windows Edge, or set `CHAT_TEST_BROWSER` to an approved local binary.
It starts an isolated loopback server serving only synthetic fixtures and
the actual CSS/module, uses a fresh headless browser profile and independent
desktop and 390px mobile viewport, and checks width/overflow, input focus,
malicious HTML as literal text without a network request, sequence/epoch
replay, reset, public progress/usage, cancellation failure/success and
unknown/terminal fencing. No real web account, provider model, or user
data is loaded. Browser fixture and actual host controller are separate
tests; this is not a live desktop end-to-end acceptance.
