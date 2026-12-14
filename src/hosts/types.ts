import type { HostFamily } from '../cli/terminal.js';

export const CANONICAL_SKILL_NAMES = [
  'missionspec',
  'missionspec-discovery',
  'missionspec-draft',
  'missionspec-task-breakdown',
  'missionspec-review',
  'missionspec-implement',
  'missionspec-archive',
  'missionspec-pause-resume',
] as const;

export type CanonicalSkillName = (typeof CANONICAL_SKILL_NAMES)[number];

export const ALL_HOST_FAMILIES: readonly HostFamily[] = ['copilot', 'codex', 'claude'] as const;

export interface HostAdapter {
  readonly family: HostFamily;
  readonly skillBaseDir: string; // POSIX relative directory
  getSkillRelativePath(skillName: CanonicalSkillName): string;
}
