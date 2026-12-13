# Getting Started with MissionSpec

MissionSpec (`@msn-control/missionspec`) brings a specification-first development workflow and eight first-party agent skills into any Git repository.

## 1. Requirements

- **Node.js:** `>= 22.0.0` (Node 22 LTS or Node 24)
- **Git:** An initialized Git repository (standard checkout or `git worktree`)
- **Supported Coding Client:** GitHub Copilot CLI, Codex CLI, Claude Code (CLI), GitHub Copilot app, ChatGPT Desktop, or Claude Desktop

## 2. Install the CLI

```bash
npm install -g @msn-control/missionspec@latest
missionspec --version
```

## 3. Initialize Your Project

From inside your Git repository:

```bash
cd your-project
missionspec init
```

Interactive `init` resolves the Git worktree root, prompts you to select host families (`copilot`, `codex`, `claude`), previews the files to be written, and installs:
- `MISSIONSPEC.md` at the worktree root (a short repository map for desktop lookup and fresh sessions)
- `.missionspec/config.json` and `.missionspec/managed-skills.json`
- Copies of the eight canonical skills under `.github/skills/`, `.agents/skills/`, and/or `.claude/skills/`

For non-interactive initialization in CI or scripts:

```bash
missionspec init --agents copilot,codex,claude --yes
```

Repeating `missionspec init` with the same options on an unchanged repository produces zero diff and exits `0`. If you have customized a managed skill file, `init` and `missionspec skills refresh` preserve your edits and report the conflict (exit `4`).

## 4. Walk Through a Change

1. **Discover & Draft:** Open your coding agent and describe what you want to investigate or change. The `missionspec` Router and `missionspec-discovery` / `missionspec-draft` / `missionspec-task-breakdown` skills create `.missionspec/changes/<id>/` with stable `R-`, `AC-`, and `T-` IDs.
2. **Review & Approve:** Ask your agent to review the plan (`missionspec-review`). It runs `missionspec validate <id> --json`, resolves ambiguities with worked examples, and prints the exact SHA-256 `revision` digest. Run the approval command in your own interactive terminal:
   ```bash
   missionspec approve <id> --revision <sha256-digest>
   ```
3. **Implement & Verify:** In a fresh session, say `"Implement the approved change"`. The `missionspec-implement` skill claims the worktree writer (`missionspec resume <id> --claim ...`), executes tasks in dependency order, and runs ordinary project checks (`missionspec check run ...`).
4. **Pause & Resume (Optional):** Say `"Pause"` to snapshot `HEAD`, staged index entries, and working-tree files into a `handoffRef` that can be resumed in another CLI or desktop client.
5. **Archive:** Once all tasks are `done` and required checks pass against the current Git tree, ask to archive (`missionspec-archive`). MissionSpec previews the canonical diff, updates `.missionspec/specs/<capability>.json`, moves the change to `.missionspec/archive/<id>/`, and releases the writer.
