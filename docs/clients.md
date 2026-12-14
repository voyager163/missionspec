# Supported Clients & Qualification

MissionSpec targets three installer families (`copilot`, `codex`, `claude`) across six coding and desktop client surfaces.

## 1. Host Installer Families & Paths

| Installer Family | Target Clients | Skill Directory | Root Discovery Map |
|---|---|---|---|
| `copilot` | GitHub Copilot CLI, GitHub Copilot app | `.github/skills/<skill-name>/SKILL.md` | `MISSIONSPEC.md` |
| `codex` | Codex CLI, ChatGPT Desktop | `.agents/skills/<skill-name>/SKILL.md` | `MISSIONSPEC.md` |
| `claude` | Claude Code (CLI), Claude Desktop | `.claude/skills/<skill-name>/SKILL.md` | `MISSIONSPEC.md` |

## 2. Client Mode Requirements

### CLI Coding Sessions
- **GitHub Copilot CLI:** Discovers `.github/skills/*` from the repository worktree root.
- **Codex CLI:** Discovers `.agents/skills/*` from the repository worktree root.
- **Claude Code (CLI):** Discovers `.claude/skills/*` (and `/missionspec` slash routing) from the repository worktree root.

### Desktop Local Coding Sessions
- **GitHub Copilot app:** Select **This computer** and **Current checkout** on the source worktree.
- **ChatGPT Desktop:** Open **Codex** in **Local** mode pointed at the source worktree (keep native Worktree handoff off during qualification so worktree identity is preserved).
- **Claude Desktop:** Open local **Code** with **Worktree off** in the source folder.

Each desktop coding session verifies its runtime adapter (`A22`) before receiving a writer grant and binds its `adapterInstanceId` and `sourceCheckout` (`A27`, `A55`).

### Desktop Read-Only Spec Lookup (`MISSIONSPEC.md`)
When a user opens a repository folder in a read-only or general desktop chat (GitHub Copilot app with local repo open, ChatGPT Desktop **Work** with local folder granted, or Claude Desktop **Cowork** with folder access), the model reads `MISSIONSPEC.md` at the worktree root to locate:
- Canonical capabilities in `.missionspec/specs/<capability>.json`
- Active proposals and approved snapshots in `.missionspec/changes/<id>/`
- Completed change history in `.missionspec/archive/<id>/`

## 3. Qualification Matrix Status

Per the MissionSpec v1 release policy, only client/OS/Node combinations with recorded pass evidence from the two end-to-end journeys (`E2E-1` repeat-init and `E2E-2` existing repo), desktop lookup (`DL-1`), and the twelve directed cross-client handoffs (`H1`–`H12`) are advertised as qualified:

| Client | Local Coding Journey 1 (`repeat-init`) | Local Coding Journey 2 (`existing-repo`) | Desktop Spec Lookup (`DL-1`) | Directed Handoffs (`H1`–`H12`) |
|---|---|---|---|---|
| **GitHub Copilot CLI** | Pending qualification | Pending qualification | N/A (CLI) | Pending (`H1`, `H2`, `H3`, `H5`) |
| **Codex CLI** | Pending qualification | Pending qualification | N/A (CLI) | Pending (`H4`, `H7`) |
| **Claude Code (CLI)** | Pending qualification | Pending qualification | N/A (CLI) | Pending (`H4`, `H5`) |
| **GitHub Copilot app** | Pending qualification | Pending qualification | Pending qualification | Pending (`H1`, `H6`, `H8`, `H9`, `H10`) |
| **ChatGPT Desktop** | Pending qualification | Pending qualification | Pending qualification | Pending (`H2`, `H6`, `H7`, `H10`, `H11`, `H12`) |
| **Claude Desktop** | Pending qualification | Pending qualification | Pending qualification | Pending (`H3`, `H8`, `H9`, `H11`, `H12`) |
