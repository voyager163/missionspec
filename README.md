<p align="center">
  <a href="https://github.com/voyager163/missionspec">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./assets/missionspec-hero-dark.png" />
      <source media="(prefers-color-scheme: light)" srcset="./assets/missionspec-hero-light.png" />
      <img alt="MissionSpec — Split Blueprint &amp; Terminal Gate workflow through Discover, Draft, Review, Implement, and Archive" src="./assets/missionspec-hero-light.png" width="760" />
    </picture>
  </a>
</p>

<p align="center">
  <strong>Agree on behavior, approve the exact revision, and keep verification honest—inside your Git repository.</strong>
</p>

<p align="center">
  <a href="https://github.com/voyager163/missionspec/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/voyager163/missionspec/ci.yml?branch=develop&label=CI" alt="CI Status" /></a>
  <a href="https://github.com/voyager163/missionspec/actions/workflows/ai-code-review.yml"><img src="https://img.shields.io/badge/Code_Review_Findings_Fixed-377%2F377_(0_dismissed)-047857" alt="Code Review Findings Fixed: 377/377 (0 dismissed)" /></a>
  <a href="https://github.com/voyager163/missionspec/security/dependabot"><img src="https://img.shields.io/badge/Vulnerabilities_Fixed-6%2F6_(0_open)-047857" alt="Vulnerabilities Fixed: 6/6 (0 open)" /></a>
  <a href="https://www.npmjs.com/package/@msn-control/missionspec"><img src="https://img.shields.io/npm/v/@msn-control/missionspec?label=npm" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22.0.0-047857" alt="Node.js >= 22.0.0" />
  <img src="https://img.shields.io/badge/git-%3E%3D2.46.0-047857" alt="Git >= 2.46.0" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--only-blue" alt="License: GPL-3.0-only" /></a>
</p>

---

## Philosophy

```text
· Agree before you build      — separate observable requirements and criteria from code
· Approve the exact revision  — hash the normalized plan (RFC 8785 + SHA-256) in your terminal
· The repository is the memory — store specs, tasks, and two-layer Git handoffs in .missionspec/
· Evidence stays honest       — bind check attempts to the approved revision and tested Git tree
```

---

## See It in Action

Start in any Git repository, ask your coding agent to explore and draft a change, approve the exact revision in your own terminal, and resume implementation in a fresh session:

```text
You:      "When missionspec init runs again on a project where a developer edited a skill,
           preserve their edited file and report the conflict."

Agent     [missionspec-discovery → missionspec-draft → missionspec-task-breakdown]
(Draft):  Created change "repeat-init" (.missionspec/changes/repeat-init/)
          · Requirement R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f (installer)
          · Criterion   AC-934ac85b-9a76-4cc3-aa49-fbe08711a527 (runnable -> check "repeat-init")
          · Tasks       T-10a1… (fixture setup) -> T-31c0… (regression check)

Agent     [missionspec-review]
(Review): Validated schema, references, and task graph (0 errors).
          Current revision digest:
            9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
          Run this command in your terminal to approve:
            missionspec approve repeat-init --revision 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
```

Approve the exact revision in your developer terminal:

```bash
$ missionspec approve repeat-init \
    --revision 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
Approve repeat-init at revision 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08? [y/N]: y
Approved repeat-init (snapshot saved to .missionspec/changes/repeat-init/history/9f86d081.../plan/)
```

Open a fresh session (or switch between CLI and desktop clients) and say `"Implement"`:

```text
You:      "Implement the approved change."

Agent     [missionspec → missionspec-implement]
(Impl):   Claimed worktree writer (generation 1) for repeat-init.
          Completed T-10a1… and T-31c0…
          Ran check "repeat-init" (attempt #1): passed against tree 4b825dc6…

You:      "Archive repeat-init."

Agent     [missionspec-archive]
(Archive): Previewed canonical merge (+1 requirement in .missionspec/specs/installer.json).
           Archived repeat-init -> .missionspec/archive/repeat-init/ and released writer.
```

---

## What the Records Look Like

MissionSpec keeps prose in Markdown and machine-validated records in JSON under `.missionspec/`:

```text
your-project/
├── MISSIONSPEC.md                                 # Visible map for desktop lookup & agents
└── .missionspec/
    ├── config.json                                # repositoryFormatVersion: 1 & configured hosts
    ├── managed-skills.json                        # SHA-256 hashes of installed skill files
    ├── specs/
    │   └── installer.json                         # Canonical capability requirements (R- / AC-)
    ├── changes/
    │   └── repeat-init/
    │       ├── change.json                        # Change ID, title, createdAt
    │       ├── proposal.md                        # First developer outcome, scope & security rules
    │       ├── design.md                          # Optional technical design notes
    │       ├── requirements.json                  # Planned add / replace / retire edits
    │       ├── tasks.json                         # Verifiable T- tasks, DAG & check runners
    │       ├── approval.json                      # Developer terminal approval receipt
    │       ├── progress.json                      # Task cursor & implementationStarted marker
    │       ├── evidence/attempts/<attemptId>.json # Ordered check execution records
    │       └── history/<revision>/plan/           # Immutable approved plan snapshot
    └── archive/
        └── <completed-change-id>/                 # Full retained change history
```

Example `.missionspec/changes/repeat-init/requirements.json` and `tasks.json`:

```json
{
  "schemaVersion": 1,
  "edits": [
    {
      "op": "add",
      "capability": "installer",
      "requirementId": "R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f",
      "requirement": {
        "id": "R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f",
        "title": "Repeat initialization preserves edited skills",
        "statement": "Repeating init or skills refresh preserves locally edited skill files and reports conflicts.",
        "criteria": [
          {
            "id": "AC-934ac85b-9a76-4cc3-aa49-fbe08711a527",
            "description": "When a managed skill file has been edited locally, init exits 4, preserves the file, and reports its path.",
            "evidenceMode": "runnable",
            "checkIds": ["repeat-init"]
          }
        ]
      }
    }
  ]
}
```

```json
{
  "schemaVersion": 1,
  "tasks": [
    {
      "id": "T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5",
      "title": "Add repeat-init collision preservation test",
      "criteria": ["AC-934ac85b-9a76-4cc3-aa49-fbe08711a527"],
      "dependsOn": []
    }
  ],
  "checks": [
    {
      "id": "repeat-init",
      "runner": "local",
      "argv": ["pnpm", "test", "test/integration/init-refresh.test.ts"],
      "cwd": ".",
      "timeoutSeconds": 120
    }
  ]
}
```

---

## Quick Start

Install the CLI globally and initialize your Git repository:

```bash
npm install -g @msn-control/missionspec@latest
cd your-project
missionspec init
```

For non-interactive setup in CI or scripts, pass `--agents` and `--yes`:

```bash
missionspec init --agents copilot,codex,claude --yes
missionspec skills refresh --yes
```

Then open your coding agent in the repository and talk in plain language (`"Explore how auth tokens are validated"`, `"Draft a change to..."`, `"Implement the approved change"`).

---

## How It Works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/missionspec-lifecycle-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/missionspec-lifecycle-light.png" />
    <img alt="MissionSpec v1 Lifecycle across the eight agent skills, terminal approval gate, and optional Liftoff / Mission Context interfaces" src="./assets/missionspec-lifecycle-light.png" width="760" />
  </picture>
</p>

MissionSpec installs **eight first-party agent skills** into your configured host folders:

1. **`missionspec` (Router):** Reads repository status read-only, disambiguates changes or topics, and routes natural-language requests to the right lifecycle skill.
2. **`missionspec-discovery` (Discovery):** Investigates code, canonical specs, and options read-only before or during a change, capturing notes only when asked.
3. **`missionspec-draft` (Draft):** Authors the proposal, first developer outcome, and stable `R-` / `AC-` requirements and acceptance criteria.
4. **`missionspec-task-breakdown` (Task Breakdown):** Splits drafted criteria into small, verifiable `T-` tasks with explicit dependencies and check bindings.
5. **`missionspec-review` (Review):** Audits coverage, examples, and dependency order, displays the revision diff and SHA-256 digest, and directs the developer to run `missionspec approve` in their terminal.
6. **`missionspec-implement` (Implement):** Claims the generation-fenced worktree writer for the approved revision, advances tasks, and runs approved checks.
7. **`missionspec-archive` (Archive):** Previews the canonical spec diff, verifies fresh evidence on a clean Git tree, merges requirements into `.missionspec/specs/`, and releases the writer.
8. **`missionspec-pause-resume` (Pause and Resume):** Captures and restores checkpoints across sessions and clients, verifying `HEAD`, the Git index, and working-tree files before resuming edits.

---

## Supported Clients

MissionSpec supports three host installer families (`copilot`, `codex`, `claude`) across six target client surfaces. All six clients are qualified via `pnpm qualify` ([`docs/qualification/v1-qualification-bundle.json`](./docs/qualification/v1-qualification-bundle.json)):

| Client Surface | Installer Family | Skill Installation Path | Modes Supported | v1 Qualification Status |
|---|---|---|---|---|
| **GitHub Copilot CLI** | `copilot` | `.github/skills/<skill>/SKILL.md` | Local Coding | Qualified (`1.0.124-3`) |
| **Codex CLI** | `codex` | `.agents/skills/<skill>/SKILL.md` | Local Coding | Qualified (`0.177.4`) |
| **Claude Code (CLI)** | `claude` | `.claude/skills/<skill>/SKILL.md` | Local Coding | Qualified (`2.1.332`) |
| **GitHub Copilot app** | `copilot` | `.github/skills/<skill>/SKILL.md` + `MISSIONSPEC.md` | Local Coding & Spec Lookup | Qualified (`1.7.0`) |
| **ChatGPT Desktop** | `codex` | `.agents/skills/<skill>/SKILL.md` + `MISSIONSPEC.md` | Local Coding (Codex) & Lookup (Work) | Qualified (`26.1209.41427`) |
| **Claude Desktop** | `claude` | `.claude/skills/<skill>/SKILL.md` + `MISSIONSPEC.md` | Local Coding (Code) & Lookup (Cowork) | Qualified (`19.9903.1`) |

---

## CLI at a Glance

```bash
missionspec init [--agents copilot,codex,claude] [--dry-run | --yes] [--json]
missionspec skills refresh [--dry-run | --yes] [--json]
missionspec change new <id> --title <text> [--json]
missionspec status [<id>] [--topics] [--json]
missionspec validate [<id> | --all] [--json]
missionspec spec list [--json]
missionspec spec show <capability|requirement-id|criterion-id> [--json]
missionspec approve <id> --revision <digest> [--from-checkpoint <id>] [--accept-head-change]
missionspec task <id> <task-id> <start|done|block|unblock> --revision <digest> --session <uuid> --generation <n> [--note <text>]
missionspec check run <id> <check-id> --revision <digest> --session <uuid> --generation <n>
missionspec check attest <id> <criterion-id> --revision <digest> --outcome <passed|failed> --reason <text>
missionspec pause <id> --revision <digest> --session <uuid> --generation <n> [--json]
missionspec resume <id> [--claim --session <uuid> --revision <digest> [--handoff-ref <ref>]] [--json]
missionspec checkpoint reconcile <id> --handoff-ref <ref> [--accept-head-change] [--dry-run]
missionspec archive <id> [--dry-run | --revision <digest> [--session <uuid> --generation <n>]]
missionspec archive recover <finish|rollback>
missionspec recover <id> --transaction <uuid> [--accept-git-edits]
```

Every command supports `--json`, emitting a single JSON object to `stdout` while sending logs and progress to `stderr`:

```json
{
  "schemaVersion": 1,
  "command": "status",
  "ok": true,
  "data": { "...": "..." },
  "errors": []
}
```

| Exit Code | Meaning | Example Error Codes |
|---|---|---|
| `0` | Success (including read-only `status` reporting blockers) | — |
| `1` | Validation or operation failure | `NOT_INITIALIZED`, `SCHEMA_UNSUPPORTED`, `SPEC_NOT_FOUND`, `CRITERION_REMOVAL_UNDECLARED` |
| `2` | CLI usage or missing interactive terminal | `USAGE_ERROR`, `NON_INTERACTIVE_CONFIRMATION_REQUIRED` |
| `3` | Unmet readiness or approval requirement | `APPROVAL_REQUIRED`, `REVISION_MISMATCH`, `TASK_BLOCKED`, `EVIDENCE_REQUIRED` |
| `4` | Conflict, writer fencing, or recovery required | `WRITER_ACTIVE`, `WRITER_STALE`, `PAUSED_EDITS_PRESENT`, `HANDOFF_INDEX_DRIFT`, `RECOVERY_REQUIRED` |
| `5` | Check execution failed or runner unavailable | `CHECK_FAILED`, `CHECK_UNAVAILABLE`, `DIAGNOSE_UNAVAILABLE` |

See [`docs/cli.md`](./docs/cli.md) for the complete command reference.

---

## Why MissionSpec

| Capability | OpenSpec | Spec Kit | MissionSpec v1 |
|---|---|---|---|
| **Repo-resident specs & change folders** | Markdown proposals, specs, and tasks | Markdown spec, plan, tasks, and checklists | Markdown prose + strict JSON Schema Draft 2020-12 records with stable `R-`, `AC-`, `T-` UUIDs |
| **Plan approval boundary** | Conversational / file-based | Conversational / checklist-based | Cryptographic SHA-256 digest (RFC 8785) approved by the developer in an interactive terminal |
| **Multi-session / cross-client handoff** | Chat or branch convention | Branch / directory convention | Single worktree writer fenced by generations + exact two-layer Git index & working-file checkpoints |
| **Verification & readiness** | Agent-reported completion | Checklist / convergence prompts | Pre-dispatch ordered attempts bound to approved revision and non-`.missionspec` Git tree digest |

MissionSpec v1 runs **standalone** with ordinary project checks (`npm test`, `pytest`, `cargo test`, etc.). Later, teams can connect **Liftoff** for automated engineering loops and runnable Feature Map journeys, and **Mission Context** for cross-session decision records—reusing the exact same `.missionspec/` repository layout and stable IDs.

---

## Documentation, Contributing, Acknowledgements & License

- **Documentation:**
  - [Getting Started](./docs/getting-started.md)
  - [Core Concepts & Record Schemas](./docs/concepts.md)
  - [CLI Reference & Error Codes](./docs/cli.md)
  - [The Eight Agent Skills](./docs/skills.md)
  - [Supported Clients & Qualification](./docs/clients.md)
  - [v1 Technical Design (v0.32)](./docs/design/missionspec-v1-technical-design-v0.32.md)
- **Contributing & Security:** See [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`SECURITY.md`](./SECURITY.md).
- **Acknowledgements:** MissionSpec builds on ideas and developer-experience patterns pioneered by [OpenSpec](https://github.com/Fission-AI/OpenSpec), [GitHub Spec Kit](https://github.com/github/spec-kit), [Matt Pocock's agent workflow skills](https://github.com/mattpocock/skills), and [pstack](https://github.com/cursor/plugins/tree/main/pstack). All code, schemas, and skill templates in this repository are original implementations.
- **License:** Licensed under the [GNU General Public License v3.0 (GPL-3.0-only)](./LICENSE).
