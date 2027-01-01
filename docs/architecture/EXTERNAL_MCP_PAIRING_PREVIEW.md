# External MCP pairing candidate (not enabled)

ContentStudio may serve a user-selected external MCP client, independently of
ContentStudio launching vendor executables. This isolated preview does not
install or enable a service. The built-in agent and existing integrations are
unchanged; the vendor AppContainer resolver issue remains separately blocked.

A trusted host selects explicit platforms, up to five minutes and eight reads,
and creates one ephemeral pairing ticket. The host passes it only to a
user-initiated stdio connector process (not a persistent CLI config, logs or
model context). The adapter deletes the environment entry and requests pairing
only on its first tool call, not initialization or discovery. A dedicated
native Windows default-No prompt displays unverified client identity,
selected scope, budget, validity, and data transfer warning. A ticket permits
asking for consent, not reading data. Pairing consumes it before awaiting
consent; rejection, cancellation, expiry, revoked grant, disconnected request,
and missing or invalid ticket fail closed. No re-pair on the same ticket.
The grant is held in the connector process, not returned in a tool response.
The broker remains loopback-only, rejects browser Origin, proxy headers and
unexpected arguments; grant scopes enforce aggregate cached metrics only.
No titles, private data, refresh, writes, raw OpenCLI bridge or credentials.

The standalone controller requires a trusted host-specified absolute native
helper executable. It is not yet linked to the installed host settings or
persistent grant config. The actual client identity is unverified; bearer
secrets do not restrict the permissions of the external client OS process, or
protect against malicious same-user code. A production host must ensure
trusted helper provenance, protected ephemeral ticket delivery, native UI
review and user-controlled revocation; do not enable this candidate for real
data until these gates pass. QA injects only synthetic consent, not human
approval, and uses the real official MCP SDK and separate synthetic SQLite.

Run: node app/scripts/external-mcp-pairing-check.mjs
