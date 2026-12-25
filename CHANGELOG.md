# Changelog

All notable changes to `@msn-control/missionspec` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- Retain ancestor locks until active nested work finishes, even when a sibling fails.
- Recheck nested Git state after the last parent status call. Retry membership changes up to three passes so ignored files do not falsely invalidate snapshots.
- Keep recovery journals and staging until restored plan files and directory entries are durably flushed.

### Added
- Phase 0 foundation: TypeScript ESM CLI skeleton, `--json` envelope, deterministic exit codes (`0`–`5`), SVG/PNG hero and lifecycle diagrams, documentation skeleton, and cross-platform CI matrix.
