# Windows native execution boundary feasibility (QA only)

This is a standalone synthetic probe, not the installed CLI runner or a
new product feature. Tested on hqhsec with an ordinary, non-elevated
Windows token. It never starts AGY, Codex, CodeBuddy, the application
server, a login, or a real model, and it never accesses actual user data.

The probe creates a unique temporary AppContainer profile, grants that SID
read-only permission to a newly created synthetic source and executable,
and uses the OS-created profile's private writable location. It launches
the native fixture with SECURITY_CAPABILITIES (zero), an explicit bounded
environment and JOB_LIST during CreateProcess, with non-inheritable job
handles, active-process limit 2 and kill-on-close. It deliberately uses no
internet/private-network capability or loopback exemption.

Actual evidence in the final run:

* TokenIsAppContainer=1 and token capability count=0, no parent synthetic
  environment tripwire.
* Granted fixture read and private workspace write succeeded.
* Read and write to a sibling synthetic file without a grant returned
  access denied; the host rechecked its unchanged bytes.
* Host baseline connection to the ephemeral loopback listener succeeded;
  the AppContainer connection failed and the listener saw no connection.
* A real descendant also had an AppContainer token and was in the same job.
  Third instance did not execute; both live processes terminated when the
  parent closed the last job handle.
* The nonce profile was deleted and its exact directory was absent afterward.
  The scratch directory and listener were removed. No system security
  setting, firewall rule, account, or installed application was modified.

Important failed attempts: a standard user could not relabel the arbitrary
D: workspace to low integrity; do not silently elevate or widen permissions.
An overly sparse environment failed CreateProcess with Windows error 203;
an explicit profile-local environment plus required Windows variables
worked. This does not establish that arbitrary user workspaces are writable
from AppContainer. Staging inputs and exporting only authorized results are
the preferred next investigation. Network denial was demonstrated only
against an actual local listener; no internet or vendor account was used.
Job Objects alone are process control, not a file or network security
boundary. Real CLI compatibility, publisher/installer trust, DLLs,
allowed egress, constrained host-tool IPC, approvals, and revocations
remain separate acceptance gates. Keep real CLI execution closed until
those gates pass.

Reference: Microsoft Learn [Launch an AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/implementing-an-appcontainer),
[AppContainer isolation](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation),
[Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects),
[UpdateProcThreadAttribute](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute),
[Mandatory Integrity Control](https://learn.microsoft.com/en-us/windows/win32/secauthz/mandatory-integrity-control).
