import type { CanonicalSkillName, HostAdapter } from './types.js';

export const copilotAdapter: HostAdapter = {
  family: 'copilot',
  skillBaseDir: '.github/skills',
  getSkillRelativePath(skillName: CanonicalSkillName): string {
    return `.github/skills/${skillName}/SKILL.md`;
  },
};
