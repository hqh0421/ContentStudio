# Synthetic native run custody receipt (candidate)

This is an isolated Windows-only preview, not an enabled vendor CLI or a product-wide recovery mechanism.

- The trusted HTTP host writes and flushes an exclusive custody record of the claimed job, selected manifest (or fixed fixture digest), root identity, helper hash and one-time output nonce before launching.
- The native helper opens its own exclusive, create-new receipt before staging, binds the canonical root and helper executable hash, nonce, randomly allocated stage/profile run identifier and native selection proof digest. It records the actual stage file identity and synthetic AppContainer SID/profile path identity digest before running the child.
- Normal retirement is written only after the stage is cleared and profile deletion has been confirmed (or no profile was created). A completed output records its exact file identity from the create-new handle. The receipt is not an approval token and does not authorize replay or export.
- An explicit native recovery command can inspect a receipt after its owner closes the handle. It does not enumerate directories or delete uncertain stage/profile objects. It may remove only the original, exact single-link fixed synthetic quarantine output after verified retirement, native root/helper binding, file identity and bytes. A missing/torn/mismatched receipt, active lock, same bytes with a different file identity, or unknown output is denied or reported pending; the exported destination remains independent.
- No automatic production restart, profile garbage collector, human consent, real vendor/network/account access, actual user files or installer update is included. Receipt integrity assumes the trusted local host; a same-user administrator with arbitrary host filesystem access is not isolated by this receipt.

## Acceptance evidence

Windows hqhsec: actual controlled parent-side stdin EOF while a real AppContainer child was active, joined/removed profile and stage, no result and no replay. Exact completed-output recovery succeeded; same-size/bytes replacement, hardlink, open lock, torn receipt and unretired output denied. Original canary unchanged. The explicit forced-crash probe also ran in the first candidate build: terminating the intermediate controller left the native stage plus unretired receipt. A separate process returned cleanup_pending_unknown and the same nonce was refused (exit 2). That synthetic scratch was retained deliberately because proof of the profile/stage identity was incomplete, rather than claiming automatic cleanup or deleting a global profile. The final candidate records actual stage and profile identity before launch to support a later constrained cleanup design. Full native-helper termination and power-loss recovery remain HOLD.

Run on a new isolated scratch with a one-link copy of the actual debug ContentStudio.exe:
- app/scripts/windows-os-crash-receipt-check.mjs (default: controlled EOF, exact receipt)
- optional --crash-probe can deliberately retain a synthetic scratch if retirement is unconfirmed; do not run routinely.
- app/scripts/windows-os-selected-import-check.mjs
- app/scripts/cli-selected-import-http-check.mjs
- app/scripts/cli-operation-http-preview-check.mjs
- app/scripts/check-modules.mjs

Next: verify exact recorded stage/profile custody and a safe explicit recovery procedure in a new isolated probe, then use a bounded real vendor compatibility gate. Never sweep profiles by prefix or treat a new process as authority to resume a previous job.
