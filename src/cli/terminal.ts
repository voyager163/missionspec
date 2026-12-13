import * as readline from 'node:readline/promises';
import { MissionSpecError } from './errors.js';

export type HostFamily = 'copilot' | 'codex' | 'claude';

export interface InteractivePromptPort {
  isInteractiveTTY(): boolean;
  confirm(promptText: string, expectedToken?: string): Promise<boolean>;
  selectHosts(available: readonly HostFamily[], defaults: readonly HostFamily[]): Promise<HostFamily[]>;
}

export class NodeTtyPromptAdapter implements InteractivePromptPort {
  isInteractiveTTY(): boolean {
    return Boolean(process.stdin.isTTY && process.stderr.isTTY);
  }

  async confirm(promptText: string, expectedToken?: string): Promise<boolean> {
    if (!this.isInteractiveTTY()) {
      throw new MissionSpecError(
        'NON_INTERACTIVE_CONFIRMATION_REQUIRED',
        'Interactive terminal confirmation is required for this command.',
      );
    }
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    try {
      const suffix = expectedToken ? ` [type "${expectedToken}" or "yes" to confirm]: ` : ' [y/N]: ';
      const answer = (await rl.question(`${promptText}${suffix}`)).trim();
      if (expectedToken && answer === expectedToken) {
        return true;
      }
      return /^(y|yes)$/i.test(answer);
    } finally {
      rl.close();
    }
  }

  async selectHosts(
    available: readonly HostFamily[],
    defaults: readonly HostFamily[],
  ): Promise<HostFamily[]> {
    if (!this.isInteractiveTTY()) {
      throw new MissionSpecError(
        'NON_INTERACTIVE_CONFIRMATION_REQUIRED',
        'Non-interactive mode requires explicit --agents and --yes flags.',
      );
    }
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    try {
      const defText = defaults.join(',');
      const answer = (
        await rl.question(
          `Select agent host families (${available.join(', ')}) [${defText}]: `,
        )
      ).trim();
      if (!answer) {
        return [...defaults];
      }
      const chosen = answer
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s): s is HostFamily => (available as readonly string[]).includes(s));
      if (chosen.length === 0) {
        throw new MissionSpecError(
          'USAGE_ERROR',
          `No valid host families selected. Valid options: ${available.join(', ')}`,
        );
      }
      return Array.from(new Set(chosen));
    } finally {
      rl.close();
    }
  }
}

export class FakePromptAdapter implements InteractivePromptPort {
  public interactive: boolean;
  public confirmResponses: boolean[];
  public selectedHosts: HostFamily[];
  public promptsSeen: string[] = [];

  constructor(options?: {
    interactive?: boolean;
    confirmResponses?: boolean[];
    selectedHosts?: HostFamily[];
  }) {
    this.interactive = options?.interactive ?? true;
    this.confirmResponses = [...(options?.confirmResponses ?? [true])];
    this.selectedHosts = [...(options?.selectedHosts ?? ['copilot', 'codex', 'claude'])];
  }

  isInteractiveTTY(): boolean {
    return this.interactive;
  }

  async confirm(promptText: string, _expectedToken?: string): Promise<boolean> {
    this.promptsSeen.push(promptText);
    if (!this.interactive) {
      throw new MissionSpecError(
        'NON_INTERACTIVE_CONFIRMATION_REQUIRED',
        'Interactive terminal confirmation is required for this command.',
      );
    }
    return this.confirmResponses.shift() ?? false;
  }

  async selectHosts(
    _available: readonly HostFamily[],
    _defaults: readonly HostFamily[],
  ): Promise<HostFamily[]> {
    if (!this.interactive) {
      throw new MissionSpecError(
        'NON_INTERACTIVE_CONFIRMATION_REQUIRED',
        'Non-interactive mode requires explicit --agents and --yes flags.',
      );
    }
    return [...this.selectedHosts];
  }
}
