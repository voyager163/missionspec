export const MISSIONSPEC_MAP_PATH = 'MISSIONSPEC.md';

export function renderMissionSpecMap(): string {
  return `# MissionSpec Repository Map (\`MISSIONSPEC.md\`)

This repository uses **MissionSpec v1** to manage software specifications, approved implementation plans, verification evidence, and archived change history.

## 1. Where Specifications & Changes Live

All paths below are relative to this Git worktree root:

- **Canonical Specifications:** [\`.missionspec/specs/\`](./.missionspec/specs/)
  - Each capability is stored at \`.missionspec/specs/<capability>.json\`.
  - Contains currently effective requirements (\`R-<uuid>\`), acceptance criteria (\`AC-<uuid>\`), \`evidenceMode\`, and durable \`journeyRefs\`.
  - To answer *"What does the system currently promise or require?"*, always read \`.missionspec/specs/\` first (or run \`missionspec spec list --json\` and \`missionspec spec show <id> --json\`).
- **Active Proposals & Approved Plans:** [\`.missionspec/changes/\`](./.missionspec/changes/)
  - Each active change lives in \`.missionspec/changes/<change-id>/\`:
    - \`change.json\` — Change ID, title, and creation timestamp
    - \`proposal.md\` — First developer outcome, scope, worked examples, and versioned security rules
    - \`design.md\` — Optional technical architecture notes
    - \`requirements.json\` — Planned \`add\`, \`replace\`, and \`retire\` edits (plus \`removedCriteria\`)
    - \`tasks.json\` — Dependency-linked implementation tasks (\`T-<uuid>\`) and check runners
    - \`approval.json\` — Present only when the developer has approved a specific SHA-256 \`revision\`
    - \`history/<revision>/plan/\` — Immutable snapshot of the exact approved plan artifacts for \`<revision>\`
    - \`progress.json\` & \`evidence/\` — Task execution state and verification check receipts
- **Completed Change History:** [\`.missionspec/archive/\`](./.missionspec/archive/)
  - Once a change is verified and archived, its complete directory (including \`approval.json\`, \`history/<revision>/plan/\`, and \`evidence/\`) is retained at \`.missionspec/archive/<change-id>/\`.

## 2. How to Follow Stable IDs & Approved Snapshots

1. **Stable IDs (\`R-\`, \`AC-\`, \`T-\`):** Requirement (\`R-<uuid>\`), Acceptance Criterion (\`AC-<uuid>\`), and Task (\`T-<uuid>\`) identifiers survive wording edits, renames, and archival.
2. **Distinguishing Approved vs. Pending Proposals:**
   - A change under \`.missionspec/changes/<change-id>/\` is **approved** only if \`.missionspec/changes/<change-id>/approval.json\` exists and its \`revision\` matches the current plan digest; the exact approved text is stored in \`.missionspec/changes/<change-id>/history/<revision>/plan/\`.
   - Without a matching \`approval.json\`, a proposal under \`.missionspec/changes/\` is a **pending draft**, not current behavior.
3. **Desktop Folder Access:**
   - In **GitHub Copilot app**, open this local repository checkout.
   - In **ChatGPT Desktop (Work)** or **Claude Desktop (Cowork)**, grant read access to this repository folder to inspect canonical specs and change records directly.
`;
}
