import type { CanonicalSkillName, HostAdapter } from './types.js';

export const codexAdapter: HostAdapter = {
  family: 'codex',
  skillBaseDir: '.agents/skills',
  getSkillRelativePath(skillName: CanonicalSkillName): string {
    return `.agents/skills/${skillName}/SKILL.md`;
  },
};
