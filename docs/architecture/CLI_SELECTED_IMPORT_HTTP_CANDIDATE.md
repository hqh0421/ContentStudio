# Selected synthetic import through dedicated HTTP preview

Candidate only. Default installed ContentStudio and the ordinary fixed operation preview remain unchanged. No real vendor CLI, account, file, network or model is accessed.

The **explicit** launcher argument --cli-operation-preview --selected-import --port <isolated port> --background requires a fresh empty DATA_DIR named cs-operation-preview-import-*. Only the two host-created synthetic TXT/MD files can be selected. The ordinary launcher rejects that selected directory shape.

The UI shows each preset relative name, actual byte count and SHA-256 from the native inspector. It does not enumerate, upload or read arbitrary user files. Selection is limited to the preset opaque IDs; arbitrary paths, duplicate/empty IDs, extra fields, cross-origin and replay are rejected. The trusted host binds exact native proofs (root, file identity, size and hash) to the prepared operation digest and one expiring challenge. Neither raw proofs nor native invocation parameters are accepted from the browser. Before and after the existing native routine approval it verifies the selected manifest; then the separate native selected-file approval (default No) verifies exact absolute paths and proof. A selected input change, revoked or expired challenge cannot dispatch. The native low-level selected fixture reopens the same proofs and stages only the selected bytes; the zero-capability AppContainer child validates hashes and access-denied original reads and stage writes. The original private canary is preserved. Selected mode does not export results in this candidate; ordinary fixed-mode export continues to use its earlier independent confirmation.

## Actual isolated acceptance

- Rust offline test 5/5 and build PASS.
- Actual Windows Chrome at 390px + HTTP + SQLite + native AppContainer: select two samples via DOM, zero jobs before confirmation, both trusted QA callbacks, exact single job and successful public terminal event, original bytes unchanged; rejects unsupported/extra/duplicate selection, cross origin, wrong/replayed challenge, denial, expiry with reprepare, expiry between approval stages, root/file identity drift and revocation.
- Existing fixed preview and independent output export/cleanup regression PASS after the final change. 124/124 module links.
- Actual temporary native launcher: wrong directory refused; selected mode started on loopback, two presets, prepared one selection and revoked, runner_jobs=0. No native confirmation dialog was invoked. The first Start-Process -Wait wrapper waited for the detached worker; direct verified API checks succeeded before that exact test-owned service was stopped. This is startup/route validation, not an actual human approval.
- Native browser tests inject trusted QA consent instead of simulating a real user. Production integration, arbitrary real files, vendor authentication/network and flexible result export are not yet accepted.
