# External MCP private pipe handoff

This isolated candidate extends the one-shot pairing prototype. It is a
synthetic-only external-client preview and not an installed settings change.
A user selects platforms, TTL and call budget in the local configuration
preview, then adds the non-secret stdio configuration to their own MCP client.
The client command is the packaged runtime and fixed adapter script. There is
no ticket, grant, cookie, API key or model context in the generated config.

Discovery/initialize do not start a backend. The first call starts the fixed
native launcher relative to the candidate package. That launcher validates a
new empty local preview directory, fixed scope, and direct local program paths;
it clears inherited environment and starts the dedicated synthetic node host
with inherited anonymous stdin/stdout. The host creates a new synthetic DB,
fingerprints the adjacent native helper and sends exactly one bounded handshake
through its private stdout pipe. The model-facing stdio output never receives
the ticket or bearer grant. The adapter uses the private ticket once to request
the native default-No confirmation. EOF in the control pipe, denial, timeout,
revoke or disconnect closes or invalidates the authorization. Cleanup is
restricted to the exact created directory and recorded fixture objects;
unrecognized objects are left pending rather than swept.

The host lifecycle and tool adapter are independent of vendor CLI isolation.
The parent client itself is unverified and runs under its own OS permissions;
a malicious same-user process is not isolated by this design. This candidate is
not signed as a production installer and provenance still needs a formal
release gate. No production data, settings, live accounts or actual third-party
client credentials are touched. Human Yes in the real native dialog is not
simulated: only a separate test-only fixture supplies affirmative consent.
Never use QA injection with real data. A later real settings integration and
user-approved genuine client pairing are required before rollout.

Tests:
- node app/scripts/external-mcp-private-handoff-check.mjs (in temporary portable layout)
- CS_PREVIEW_CHROME=<Chrome executable> node app/scripts/external-mcp-config-browser-check.mjs
- previous read/sync/pairing regressions and Rust native tests.
