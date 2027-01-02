# Changelog

All notable changes to `@msn-control/missionspec` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- Check ignored Git rules and resolve snapshots from the checkout root. Reverify existing pack stages on retry and recheck release identity after asset downloads.
- Report recovery only for the transaction completed by this caller. Avoid duplicate Git snapshot checks, tolerate missing temporary directories, and respect empty local author names.
- Stop automated preflight at headless approval rejection. Declining interactive qualification reports cancellation instead of a stack trace.
- Cancel pending nested locks on inherited release, check local Git rules without rejecting unrelated fetches, and verify release assets before and after publication.
- Normalize lock directories, validate Git marker paths, detect late parent file changes, flush restored stages before journal retirement, and recheck release identity between asset mutations.
- Retain only inherited locks during nested work. Reject Git administrative directories as workspaces, refresh ignored directories after changes, and check published tags for duplicate drafts before mutating releases.
- Detect detached submodule markers and late additions under application paths such as `src/.missionspec/`.
- Flush recovered release renames before retiring backups and journals. Release a newly published staging lock if temporary cleanup fails.
- Use the interactive test prompt for amendment recovery fixtures and retry transient cleanup races in disposable Git repositories.
- Recheck nested Git state after the last parent status call. Retry membership changes up to three passes so ignored files do not falsely invalidate snapshots.
- Keep recovery journals and staging until restored plan files and directory entries are durably flushed.

### Added
- Phase 0 foundation: TypeScript ESM CLI skeleton, `--json` envelope, deterministic exit codes (`0`–`5`), SVG/PNG hero and lifecycle diagrams, documentation skeleton, and cross-platform CI matrix.
