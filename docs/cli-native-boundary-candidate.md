# Desktop native-action boundary (2027-01-01 candidate)

The standalone desktop launcher previously started a server that listened on
all interfaces, and only WorkBuddy had the local-origin check on chat,
dispatch, install, login and test. Runner job reads and cancellation were also
unguarded. The new actual server/launcher boundary binds native mode to
127.0.0.1; explicit container mode retains its existing published-port
configuration. Desktop mode cannot inherit that container bind mode.
All runner endpoints (including settings, config, logs and cancellation), CLI
chat, and native-session deletion now check loopback socket, loopback Host,
exact Origin on mutations and same-origin browser fetch metadata when present.
The remote connection summary does not probe or expose local runner paths.
Ordinary non-native functionality remains on its existing application routes.

The request cannot override the local runner workspace: only the configured,
existing, canonical local directory is accepted, with no process-CWD fallback.
For fresh installs without a configured or existing legacy vault, the app's
own data/workspace is created only on an eligible local task. The AGY command
no longer sets the broad permission-bypass flag or auto mode. Actual vendor
permission behavior is not asserted, and blocked headless operations must not
be retried with an approval bypass. These changes do not certify a vendor
sandbox, restrict what a same-user executable can read, or prove human consent.
The existing local runner still discovers/probes CLI executables, uses legacy
raw job logs, and is not the candidate public event path. Trusted native
approval, selected executable/package identity, an isolated child environment,
OS access restrictions, real session binding and authenticated renderer wiring
remain gates before enabling the new streaming mode. Do not treat Host/Origin
or desktop process identity as a user authorization token.

Verification on Windows: real server + SQLite fixture, denied cross-site,
missing Origin, forged Host and wrong workspace across all providers/endpoints,
remote connection summary, positive non-dispatch local calls, and actual AGY
command builder. Fixture server forbids all subprocess creation and outbound
connections, with zero tripwire events, no runner job or blocked message rows,
then removes its temporary database. Module graph 100/100; Rust launcher
`cargo check --offline`; real Chrome desktop/390px public-renderer test and
model-options regression passed. No real CLI login/dispatch, models, user data,
installation hot update, or production route activation was performed.
