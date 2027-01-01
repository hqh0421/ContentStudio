# Windows Codex resolver boundary — local root cause verified

This is a diagnostic-only candidate layered on 25c3e9f. It does not run a vendor CLI, modify an existing profile, grant any real home/ancestor access, enable network, call a model, start a container or change the installed product.

## Evidence

The installed signed Codex Desktop-internal 0.153.4 previously passed --version and --help inside a real zero-capability AppContainer, but mcp list failed resolving explicitly scoped CODEX_HOME in both private writable and staged read-only directories.

The exact upstream release source validates the supplied home directory and then canonicalizes the path; the absent-variable branch instead uses the user's default home. It has no supported alternate resolution path here. See the [official 0.153.4 source](https://github.com/openai/codex/blob/rust-v0.153.4/codex-rs/utils/home-dir/src/lib.rs#L474-L549). [Microsoft's API reference](https://learn.microsoft.com/windows/win32/api/fileapi/nf-fileapi-getfinalpathnamebyhandlew) distinguishes NT and DOS path formats. The public [open Codex issue #45871](https://github.com/openai/codex/issues/45871) reports the same AppContainer DOS-drive mapping behavior; that is an external issue report, not an approved fix. We did not follow its instructions, patch Codex, unset CODEX_HOME, or modify its home semantics.

Independent actual Windows test on hqhsec, ordinary host versus a separately created zero-capability AppContainer child in creation-time Job active limit 1, no network, exact inherited stdout/stderr and EOF stdin:

| Operation | Ordinary host | Private nonce profile, child | Staged read-only synthetic dir, child |
|---|---|---|---|
| Metadata/direct scoped file I/O | accessible | OK (create/read synthetic marker) | OK (read marker, write denied) |
| Directory handle open | accessible | OK | OK |
| GetFinalPathNameByHandleW, NT form | not needed | OK | OK |
| GetFinalPathNameByHandleW, DOS form | not needed | OS error 5 | OS error 5 |
| Rust fs::canonicalize | OK | OS error 5 | OS error 5 |
| Lexical std::path::absolute | not needed | OK | OK |

Actual output: RESOLVER for both private and read-only had successful metadata, I/O, handle and NT resolution; DOS and canonicalize returned 5; lexical absolute succeeded. The child exited and the exact owned profile was deleted and confirmed NotFound, receipt recorded; the scoped scratch was subsequently cleaned. No real vendor or credentials were copied in this test.

This isolates the observed failure to Windows path resolution rather than ordinary directory read/write permission. The upstream issue gives one possible underlying object namespace explanation; this local probe does not inspect or modify object namespace security descriptors. A lexical path is not equivalent to a canonical physical identity and must not be substituted as a permission bypass. No third vendor retry is justified with the unchanged official binary.

Reproduce with the existing Rust compiler: compile desktop/qa/windows_path_resolution_probe.rs into a new dedicated cs-path-resolution-qa-* root as resolver-host.exe, create workspace and an exact separate workspace/resolver-child.exe copy, then invoke the host on the workspace. It creates only synthetic directories/markers and reports status codes, not paths. Clean only after the profile-retired receipt and exact scratch verification.

## Existing platform and alternative boundary

Passive read-only hqhsec observations (no new distro, daemon, VM, or feature started):
- WSL executable present, WslService/vmcompute services running, WSL and Docker backend process observations recorded; WSL distribution listing returned E_ACCESSDENIED in the restricted caller.
- Docker Desktop executables/processes exist; Docker engine version request was denied at its named pipe in this caller. This does not establish Docker's availability to the interactive user.
- WindowsSandbox.exe not found in the checked system location; no feature state or installation inferred. Hyper-V services are present but not evidence of a configured disposable VM.
- Google-signed Antigravity.exe present in its official app directory (valid signature, SHA-256 ecaae62e174d282770cd3227815a492172c44033b6e68204bcac8e28c5bca2cf); this is a GUI executable, not a verified standalone AGY CLI. The known AGY and WorkBuddy CLI locations on this machine were absent; no arbitrary same-name search/execution or GUI launch was performed.

## Product gates and next direction

1. Keep automatic external CLI invocation disabled until an adequate OS boundary and real official agent protocol are proven. Built-in Harness remains usable independently. Do not widen the user's home, drive root, named object namespace or Internet access to repair a vendor path resolver.
2. A supported vendor release with a verified AppContainer-compatible home resolver, or separately authorized disposable OS identity/VM (no personal home mounts, no network by default), could become a viable boundary. A vendor-native "read-only" tool policy is not isolation of the vendor process itself. The local environment's WSL/Docker access errors do not justify escalation to start or configure them without the user.
3. Prioritize the independent external-client direction of ContentStudio MCP: users may connect their own trusted agent client without ContentStudio spawning an agent. Keep the host broker default off, per-client explicit native human consent with narrow platform/tool/TTL scope, short-lived revocable credentials, existing cached-read business service and no raw browser/command forwarding. First implement a dedicated native-grant/controlled stdio entry point that can be checked with the official SDK, isolated data and zero model calls; no first-time actual human approval or real data transfer without user participation.
4. When the user wants real vendor automated use rather than their existing native client, discuss the isolation trade-offs and authorization explicitly. No production main/installer/release change based on this diagnostic.
