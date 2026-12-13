import type { CanonicalSkillName, HostAdapter } from './types.js';

export const claudeAdapter: HostAdapter = {
  family: 'claude',
  skillBaseDir: '.claude/skills',
  getSkillRelativePath(skillName: CanonicalSkillName): string {
    return `.claude/skills/${skillName}/SKILL.md`;
  },
};
