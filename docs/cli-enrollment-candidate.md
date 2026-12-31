# CLI identity enrollment candidate

This isolated module adds a passive native executable fingerprint preview. It
only accepts a freshly discovered, canonical local entry, rejects arbitrary
paths, work-directory executables, shell wrappers, unsupported desktop-internal
binaries and npm-package entries, checks a bounded regular executable without
running it and rechecks its byte hash and source. It never starts a process and
is not connected to app settings, routes or runner launch.

Next, the desktop controller must obtain actual human consent, persist a
record securely, and recheck it before launch. A file hash is not publisher
authentication, DLL/module/dependency identity, same-user process isolation,
or an operating-system sandbox. A process launch can race a recheck; do not
wire this candidate directly to a shell or grant issuance route. The current
legacy runner is unchanged. For npm-managed CLIs, validate the pinned official
distribution, package tree and runtime before enrollment; do not rely on its
manifest or wrapper alone. No real credentials, provider calls or model
turns are needed for the fixture.

Run `node app/scripts/cli-enrollment-candidate-check.mjs`. Windows execution
and OS-native confirmation remain future isolated acceptance steps.
