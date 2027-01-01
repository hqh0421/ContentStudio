# Windows selected synthetic import preview (candidate only)

This slice extends the existing fixed synthetic AppContainer runner. It is not wired to the installed workbench or to any vendor CLI, and no real user document/account is accessed.

- Explicit one to four files, relative ASCII names within the dedicated synthetic fixture `workspace/selected`, bounded nested path and size (64 KiB each), TXT/MD only, mandatory synthetic marker. Reject duplicate, traversal, absolute/UNC/ADS, Windows device names, reparse/junction, hardlinks and concurrent writer handles.
- Win32 handles pin each directory chain and inspect ordinary, single-link files with read-only sharing; bounded bytes are read from the same handle. Native Windows CNG SHA-256 plus file volume and index, size, exact selection name and root path/object proof form the immutable selection manifest. After the confirmation step, the native run reopens and revalidates that manifest; only those exact bytes enter a new isolated snapshot. The source is not granted any AppContainer ACL.
- Separate native dialog displays full absolute filenames, size, digest and identity; default is No. The low-level synthetic fixture run is a QA primitive, not an authorization mechanism; no real human confirmation was performed. The next slice must bind this manifest and consent to the current trusted desktop host operation, UI selection and a single expiring challenge, with cancellation and revocation, before enabling the normal runtime.
- Only staged named snapshots receive AppContainer SID read rights; the child independently checks SHA-256, rejects stage write and rejects original read. Existing zero-capability process/Job, private canary, controlled pipes and cleanup remain. The stage and AppContainer profile are removed before terminal success.
- No arbitrary output or real CLI/SSO/network access, no install hot update, no publishing or main merge.

## Actual Windows QA

On hqhsec, ordinary non-elevated token; SHA-verified copied helper, no extra dependency. Cargo offline 4 tests/build passed. `windows-os-selected-import-check.mjs` passed two actual selected TXT/MD snapshots (nested file), separate native SHA compared with Node, readonly access and original denial, cancellation and cleanup, invalid/duplicate names, concurrent writer, hardlink, same-file byte drift, equal-byte different-file identity, oversize, missing synthetic marker, junction and directory replacement. Existing `windows-os-operation-fixture-check.mjs` fixed-input/output/cancel regressions passed. Temporary profiles/stages/test directories removed. No corresponding browser selection or actual human approval is claimed.

Microsoft CNG [BCryptHash](https://learn.microsoft.com/en-us/windows/win32/api/bcrypt/nf-bcrypt-bcrypthash) documentation.


Module graph: 121/121 passed after resolving exact lock-matched offline dependencies; temporary dependency link removed.
