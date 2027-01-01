# CLI receipt-gated exchange and retired-stage crash recovery (candidate)

This isolated synthetic Windows preview builds on 61a99bc. It does not modify the installed product, execute a real vendor CLI, contact a model, use actual user files, or automatically resume jobs.

## Boundary

- Normal inspection, native consent, export and cleanup use the same exclusive native run receipt and exact recorded quarantine identity (volume, file index, creation time, single-link bounded fixed bytes). A native read handle pins the original source through read/confirmation/export; CREATE_NEW never overwrites. Host only prepares an export if the native inspection succeeds, retains independent consent, and defers cleanup while any child is active or a claimed launch lacks its native receipt. A receipt is custody evidence, not approval.
- Each staged file is created once and records exact Win32 identity, SHA-256, size and fixed name. Normal removal prechecks the entire scoped stage against the recorded set and holds exclusive DELETE-capable handles before marking them deleted; only the exact empty stage directory is removed. A same-byte replacement or extra item prevents deletion.
- Child process creation is suspended and assigned to the existing kill-on-close Job; actual PID and creation FILETIME are persisted before ResumeThread. Cancellation before resume closes the Job and waits. The profile-retired record is written only after DeleteAppContainerProfile succeeds and the precise private profile path is confirmed NotFound, not an arbitrary access failure.
- Explicit native recovery of an interrupted stage is permitted ONLY after the original helper has closed its exclusive receipt lock, the private profile-retired record is present, and the exact recorded child is independently no longer alive (original creation time plus signaled handle, or confirmed nonexistent/different creation time). It checks no quarantine output, the source root/helper identity and complete stage manifest, removes only the exact stage objects, writes stage-recovered, and does not produce/export a result or replay a nonce. If any condition cannot be proved, recovery fails closed or stays pending. Even a later recreated stage path is not swept. No profile, registry or system-wide scan/deletion occurs in recovery.
- Deliberate QA-only bounded pause is restricted to the dedicated synthetic stage-crash root shape and exact test environment flag. It happens only after profile removal, before normal stage cleanup, so a forced helper termination can be tested without leaving an active profile.

## Verification

Real Windows hqhsec, using an isolated single-link helper copy:
- windows-os-retired-stage-crash-check.mjs: actual native helper forcibly terminated after actual isolated child completion and profile retirement. While receipt locked, independent recovery refused. Actual same-byte stage replacement denied without deleting other staged objects; restored original recovered exactly and repeated no-op. Recreated stage held as unknown. No output/export/replay; original canary unchanged; owned scratch cleaned.
- windows-os-exchange-cleanup-check.mjs: actual native output, ordinary exchange and cleanup deny unowned, same-byte replacement after separate confirmation, hardlink, locked output, changed bytes and launch with no native receipt. No re-export.
- windows-os-crash-receipt-check.mjs: controlled active-child EOF retirement, exact quarantine recovery and negative cases. No active-profile forced-crash probe was repeated.
- Native selected import, real Chrome/HTTP/SQLite and AppContainer selected and fixed output paths, retained independent consent and non-overwrite behavior.
- Rust six tests, including same-content stage replacement and unknown extra file refusal; all 126 JavaScript modules link.

## Honest remaining HOLD

Forced termination while a private profile or child remains active is **not** claimed safe to auto-clean. The earlier single isolated synthetic HOLD from the 61a99bc development test remains intentionally retained; its old receipt did not prove exact stage/profile identity. Do not delete it or profile mappings by name prefix. A future separately reviewed bounded native recovery should only retire an exact proven private profile when the OS supports safe ownership verification; otherwise report pending. The next product gate should also verify known official CLI compatibility with constrained tool transport and no real model usage, rather than adding indefinite synthetic-only features. Normal main/installer/release remain unmodified.
