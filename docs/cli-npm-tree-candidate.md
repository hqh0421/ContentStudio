# Dedicated npm tree identity candidate (2027-01-01)

This is a passive verification primitive, not a CLI installation or execution
authorization. A version-specific pin must come from a separately verified
staging build and be provided by the trusted host, never learned from the live
installation, package manifest, browser, or first execution. The staging
fingerprint function must not be exposed as a runtime HTTP operation.

The exact dedicated tree includes root manifest, lockfile, package manifest,
entry point, every nested dependency, wrapper, other file and directory.
Its bounded deterministic fingerprint includes names, file size, mode and
SHA-256. Canonical local rooted locations, duplicate folded names, hardlinks,
redirected directories, non-files, byte/count/depth limits, changing identities
and missing trusted pins fail closed. The package declaration must match the
provider/version and exact pinned package-lock v3 declaration. Registry URL and
integrity syntax checks are not a registry authenticity or tarball verification.

Actual Windows bundled Node synthetic test passed: nested dependency byte drift,
addition, rename, hardlink, junction, wrong registry declaration, missing/false
pin and restoration. Full module graph 109/109 with matching existing
dependency lock; the first graph run used an incomplete dependency tree, then
re-ran with matching complete tree. Fixture and temporary link removed.
No actual vendor package, account, CLI process, network, or model invoked.

Remaining: verify official release tarballs against independently authenticated
registry integrity and complete transitive dependency closure in a dedicated
staging workflow; pin verified Node interpreter and native dependencies. Do
not trust the tree's own metadata, rely on cwd for isolation, permit ancestor
module resolution or regard this scan as atomic against same-user filesystem
changes. Filesystem ACL/reparse/alternate-stream and loader/environment/OS
isolation need a separate launch policy. An actual human confirmation and
operation-bound authorization are still required; no production route/UI,
installer, or current CLI execution behavior is changed.
