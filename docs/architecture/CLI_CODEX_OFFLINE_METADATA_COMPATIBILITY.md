# Official Desktop Codex offline compatibility gate — PASS / HOLD

Candidate only, derived from a7e768f. The independent source under desktop/qa is not linked into ContentStudio, neither installed nor shipped. It accepts a single known signer-verified local vendor copy and only three hardcoded offline metadata commands. This is not an account login mechanism or an authorization to run an agent, real tool, model turn or session.

## Actual verified source

On hqhsec, the existing Desktop app-server binary had valid Authenticode signature from OpenAI OpCo, LLC. The tested copy was 295,408,944 bytes, SHA-256 a1cf6360ca71918d5466bc3a32d9f18b7044c9128756d1949e715d277b88c9b6, reported codex-cli 0.153.4. This is a Desktop-internal executable, not a claim that every official CLI distribution is supported. The separate sandbox-bin binary was signed but not executed in this test. No binary is committed or distributed.

The wrapper verifies the exact installed publisher signature, expected size/hash, and repeats publisher/hash verification after copying to a dedicated QA directory. Native code opens the single-link exact copy under a pinned directory chain, streams SHA-256 (1 MiB buffer), holds an identity-pinned read handle preventing write/delete, and uses only exact command literals. It creates a nonce-owned OS AppContainer profile with zero capabilities, creation-time kill-on-close Job active limit 1, suspended process, verifies actual child token AppContainer SID/zero capabilities/Job membership and PID+creation FILETIME before resume, and records custody. stdin is EOF; only three explicit standard handles are inherited; stdout/stderr capture is bounded and no raw logs are emitted. The environment is an explicit minimum (private profile HOME/APPDATA/TEMP and private CODEX_HOME, system PATH only), no inherited provider/proxy secrets. No network permission, exemption, real home, actual session, model/API call or MCP tool is supplied. No global user rule or ACL is changed. Only after exact child closure and own profile actual NotFound is retirement recorded.

## Real outcomes

| Actual operation | Result |
|---|---|
| Signed Codex --version | PASS: exit 0, codex-cli 0.153.4 |
| Signed Codex --help | PASS: exit 0; usage, exec and mcp capability markers observed |
| Signed Codex mcp list, private profile CODEX_HOME | HOLD: exit 1, empty stdout, failed to resolve CODEX_HOME. Creating the folder and granting only its nonce SID private modify access did not fix. |
| Signed Codex mcp list, fresh stage read-only CODEX_HOME | HOLD: exit 1, empty stdout; failed to resolve CODEX_HOME, stderr also reports OS error 5. A second final proof reproduced the same result. |

All observed vendor children were actual zero-capability AppContainer members before execution. Every run, including failure, confirmed exact child closure and profile removal. All six staged vendor copies and QA scratch directories were verified and removed; existing production artifacts and user home were not changed. Existing desktop Rust tests passed 6/6. No real MCP config inventory/tool discovery, tool call, agent conversation or model call was achieved. Do not label MCP or full CLI compatible. mcp list is deliberately allowed only for the isolated private empty inventory. The output gate rejects other data and never prints configuration or credential content.

## Reproduce

Compile the temporary probe with the existing local Rust compiler:
rustc --edition 2021 desktop/qa/windows_vendor_metadata_probe.rs -o <dedicated-scratch>/vendor-metadata-probe.exe
Use desktop/qa/run-windows-vendor-metadata-probe.ps1 with the explicit exact known hash/size and new dedicated cs-vendor-metadata-qa-* scratch; optional -ReadOnlyStageHome selects the second isolated test. Overall exit 2 is a HOLD, not a PASS; only remove the staged vendor copy and QA scratch after explicit profile-retired and closure evidence. Unknown residue must remain quarantined. This is an independent QA probe, not a product command.

## Next practical gate

Do not relax AppContainer capabilities, grant access to the user's home/ancestor folders, copy account credentials, modify the user's global rules, or silently fall back to an unrestricted agent. The failure must be treated as a vendor/OS-boundary compatibility blocker, not a reason to bypass the gate. Investigate a clean supported isolation boundary (disposable VM/sandbox or separately authorized dedicated OS identity) and official app-server stdio protocol: initialize/initialized, empty or explicitly synthetic MCP inventory, then a scoped read-only synthetic tool via a controlled broker with zero model turns. Never create accounts, install a VM/Windows feature, use the real credential store, or run a model without the necessary authorization. Until an adequate boundary is proven, keep built-in Harness as the safe automatic runtime; any separate user-initiated native vendor use must be explicitly enrolled and honestly disclose its own permission scope. ContentStudio MCP access remains independently scoped, disabled by default and never forwards raw OpenCLI or browser commands. Do not claim vendor-native permission settings isolate the vendor executable itself. Other official vendors need their own source and compatibility checks; desktop-internal Codex is not a general distribution.
