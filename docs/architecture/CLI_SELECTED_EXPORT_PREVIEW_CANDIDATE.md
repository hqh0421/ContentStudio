# Selected synthetic import and independently authorized output

Candidate only. This is a local synthetic Windows preview; no real user files, vendor CLI, provider model, account, billing or network. The previous ordinary fixed execution/export route remains intact.

The selected native run accepts an explicit optional --output-nonce only for the low-level selected run; inspect and native import confirmation never accept that flag. The trusted HTTP host generates the nonce, validates the selected proof and starts only one bound AppContainer job. That child receives the exact read-only staged bytes, executes the fixed synthetic operation and returns a fixed result. The native host waits for profile and stage cleanup before writing the fixed quarantine bytes, and the HTTP host requires a successful child close and durable done receipt for that same job ID and selected manifest digest before offering export. The browser receives only public job ID, manifest SHA-256, target filename, size and result digest.

Execution and import consent do not authorize export. Export prepare/confirm is a separate expiring, single-use challenge. The actual native export confirmation is default No and displays the exact target and result digest; the trusted host rechecks the job/manifest identity and the selected file proof before and after confirmation. Drift, cancellation, denial, expiry, revoke and collisions fail closed; destination creation is exclusive, never overwrites. Cleanup of the exact quarantine is independent of import authority (it must still work after an input is revoked or changed). If cleanup cannot be confirmed, the UI shows cleanup pending; repeated export is blocked. A later exact cleanup never removes the exported original.

## Actual isolated acceptance

- Rust offline 5/5 and build PASS.
- Real Chrome (390px), HTTP, SQLite, native Windows AppContainer: select both fixed samples, no job before consent, actual single job, successful public result, zero extra job on export; separate selected export button, independent QA consent, displayed same manifest digest and native exact bytes, original inputs unchanged; fixed-output cleanup complete.
- Actual negative routes: empty/duplicate/unknown/extra/cross-origin, preconfirm export rejected, wrong/stale challenge, first/second consent denied/expired/revoked, same bytes with changed file ID rejected before job or export, output destination collision preserves existing bytes, export expiry and revoke, real read lock causes cleanup pending (released then exact cleanup), cancelled actual operation cannot export and leaves no quarantine. Native direct fixture additionally rejects invalid nonce/proof, output flag on inspect, and cancellation with an output nonce; previous native tests continue to pass.
- Ordinary fixed preview and independent output cleanup Chrome regression PASS; 124/124 module links.
- Actual human approval was NOT simulated: tests inject host-only QA consent, never click or invoke a real native dialog. Scope is two synthetic samples and one fixed result, not general export or real file authorization. Production crash recovery and real vendor runtime/network policy are not accepted.

Local QA only, isolated fixture roots and helper copy removed after testing. No main branch or installed version changed.
