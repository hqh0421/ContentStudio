# Actual Windows isolated operation preview (candidate only)

In the **dedicated synthetic operation preview**, the actual native launcher
now selects the fixed Windows AppContainer fixture rather than directly
spawning the Node demonstration. The old Node-only synthetic host exists
solely for test compatibility and explicitly identifies that it is not OS
isolation. No public production route, installer, vendor CLI, actual account,
model, network tool or real human approval was enabled.

The trusted preview binds the exact native executable fingerprint, fixed
prompt/model/effort and SHA-256 of a named synthetic input. It rechecks
identity/known fixture bytes before and after consent and before dispatch.
The native helper independently opens only the known bounded file with
Win32 handle-level reparse/link-count/size checks and restrictive sharing.
The ordinary user workspace and sibling canary are never ACL-granted to the
AppContainer. A new, unique scratch directory receives a byte-exact copy of
the helper and the synthetic approved input; only that stage is granted RX/R.
Real arbitrary file staging/export is not enabled.

The helper creates a disposable zero-capability AppContainer profile and
job at process creation. Explicit HANDLE_LIST allows only empty stdin, public
stdout and private stderr pipes, not the Node host's control input or
arbitrary inheritable handles; active-process limit 1 and kill-on-close are
enforced. The fixed native child confirms its actual AppContainer token and
zero capabilities, reads the staged file, proves sibling canary read/write
denial, writes a private profile marker, and emits actual timed public events.
The host checks the output marker privately, waits for process termination,
removes the nonce profile and verifies its folder absence, and removes only
the two known stage files/directory before emitting the final success event.
No output file is exported. No raw stderr is published. End-of-control-pipe
or explicit cancel closes the exact job, awaits its child and removes its
profile; no blind kill or fallback to unrestricted CLI. Abrupt OS-level
failure/profile cleanup across supervisor crash still requires recovery design.

## Actual acceptance

* Rust 4 tests and offline build.
* Direct real Windows native fixture: positive, exact private canary denial,
  private output marker, incremental pipe, actual cancellation/join and
  profile deletion; hard link and changed approved bytes refused before
  dispatch. Initial debug artifact had two Cargo hard links and was correctly
  rejected; independently copied/hash-verified single-link fixture then passed.
* Existing synthetic consent/SQLite host controller, normal Node preview,
  and real 390 px Chrome OS-mode preview with trusted synthetic approval:
  invalid/denied/revoked/challenge, input changed during consent rejected with
  zero jobs, incremental real native answer/tool events and durable completion,
  exact cancellation, no private stderr, real stage cleanup. Initial OS mode
  fixed-answer punctuation mismatch was corrected and the final run passed.
* 119/119 module graph passed.
* Real native launcher in a separate temporary install, explicit loopback
  preview port and copied verification-pinned Node/helper: actual standby
  AppContainer mode and fixed input identity, invalid challenge 409, revoke,
  zero SQLite jobs, inherited DB-path tripwire blocked. No actual human popup.
* All temporary launcher/Node/dependency links, browser profiles, databases,
  staging fixtures and nonce profiles were cleaned; existing 8787/19826
  listeners unchanged, installed v0.4.47 and main unmodified.

A zero-capability AppContainer test does not establish real vendor CLI
compatibility, restricted vendor network egress or safe host-tool IPC.
Do not grant internetClient and represent it as vendor-only. Required next
steps include controlled explicit input and output authorization for real
user-selected assets, isolated broker protocol with bounded provenance and
no command execution, lifecycle/orphan recovery, and real human approval.
No vendor account/model has been invoked. The compiled synthetic fixture is
not commercial publisher trust or a released signed installer.
