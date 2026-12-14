# Security Policy

## Security Boundaries in MissionSpec v1
MissionSpec enforces strict local security invariants by design:
1. **Path Traversal & Symlink Containment:** All paths in `.missionspec/` records are validated as worktree-relative POSIX paths. Paths containing `..`, absolute roots, or symlinks resolving outside the enclosing Git worktree are rejected with `INVALID_PATH`.
2. **Direct Command Execution (`shell: false`):** `missionspec check run` executes the approved `argv` array directly via `child_process.execFile` without shell interpolation.
3. **Cryptographic Revision Integrity:** Plan approvals bind to the SHA-256 digest of the RFC 8785 canonicalized JSON records and LF-normalized Markdown artifacts. Any edit to `change.json`, `proposal.md`, `design.md`, `requirements.json`, or `tasks.json` invalidates prior approval.
4. **Terminal-Only Human Approval:** `missionspec approve` requires an interactive developer terminal (`TTY`) and cannot be invoked by agent skills.
5. **Zero Telemetry:** MissionSpec v1 makes no background network requests and collects no telemetry.

## Reporting a Vulnerability
Please report suspected security vulnerabilities privately via [GitHub Security Advisories](https://github.com/voyager163/missionspec/security/advisories/new) rather than opening a public issue. Include:
- Affected version and operating system
- Minimal reproduction steps or fixture
- Impact assessment (e.g., path escape, approval bypass, writer fence bypass, or unapproved command execution)
