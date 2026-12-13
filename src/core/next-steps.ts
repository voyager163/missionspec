import type {
  ChangeLifecycleState,
  NextStepItem,
  TransactionJournalRecord,
} from './types.js';

export interface NextStepsInput {
  mode: 'list' | 'detail';
  selectedChangeId: string | null;
  activeChanges: Array<{
    id: string;
    title: string;
    state: ChangeLifecycleState;
    revision: string | null;
    approvedRevision: string | null;
    canImplement: boolean;
    canArchive: boolean;
    requiresReapproval: boolean;
  }>;
  archivedChange?: {
    id: string;
    revision: string | null;
  };
  pendingTransaction?: {
    disposition: 'running' | 'interrupted' | 'conflict';
    journal: TransactionJournalRecord;
    gitDrifted?: boolean;
  } | null;
  pendingPlanningPauses?: Array<{
    requestId: string;
    targetId: string;
    state: 'pending' | 'stale_unpublished' | 'archived_published' | 'archived_unpublished';
    canRetry: boolean;
    worktreeMismatch?: boolean;
    checkoutMismatch?: boolean;
  }>;
}

export function computeNextSteps(input: NextStepsInput): NextStepItem[] {
  // 1. Live or interrupted transactions take top priority (A6, A17, A20-A25)
  if (input.pendingTransaction) {
    const { disposition, journal, gitDrifted } = input.pendingTransaction;
    if (disposition === 'running') {
      return [
        {
          action: 'wait_transaction',
          actor: 'agent',
          changeId: journal.changeId,
          revision: journal.revision,
          message: `Wait for live ${journal.operation} transaction ${journal.transactionId} to complete.`,
        },
      ];
    }
    if (disposition === 'conflict') {
      return [
        {
          action: 'inspect_recovery',
          actor: 'developer',
          changeId: journal.changeId,
          revision: journal.revision,
          message: `Inspect inconsistent ${journal.operation} recovery records for change "${journal.changeId}".`,
        },
      ];
    }

    // disposition === 'interrupted'
    if (journal.operation === 'archive') {
      const subCmd = journal.phase === 'prepared' ? 'finish' : 'finish';
      return [
        {
          action: 'finish_archive_recovery',
          actor: 'developer',
          changeId: journal.changeId,
          revision: journal.revision,
          message: `Finish interrupted Archive for "${journal.changeId}" (phase: ${journal.phase}).`,
          argv: ['missionspec', 'archive', 'recover', subCmd],
        },
      ];
    }

    if (journal.operation === 'claim') {
      const actionName =
        journal.claimKind === 'takeover'
          ? 'finish_takeover_recovery'
          : 'finish_claim_recovery';
      return [
        {
          action: actionName,
          actor: 'developer',
          changeId: journal.changeId,
          revision: journal.revision,
          message: `Complete interrupted ${journal.claimKind ?? 'claim'} recovery for "${journal.changeId}".`,
          argv: [
            'missionspec',
            'recover',
            journal.changeId,
            '--transaction',
            journal.transactionId,
            '--json',
          ],
        },
      ];
    }

    if (journal.operation === 'pause') {
      if (gitDrifted) {
        return [
          {
            action: 'review_pause_git_edits',
            actor: 'developer',
            changeId: journal.changeId,
            revision: journal.revision,
            message: `Review Git edits made during interrupted Pause for "${journal.changeId}".`,
            argv: [
              'missionspec',
              'recover',
              journal.changeId,
              '--transaction',
              journal.transactionId,
              '--accept-git-edits',
            ],
          },
        ];
      }
      return [
        {
          action: 'finish_pause_recovery',
          actor: 'developer',
          changeId: journal.changeId,
          revision: journal.revision,
          message: `Complete interrupted Pause recovery for "${journal.changeId}".`,
          argv: [
            'missionspec',
            'recover',
            journal.changeId,
            '--transaction',
            journal.transactionId,
            '--json',
          ],
        },
      ];
    }

    if (journal.operation === 'reapproval') {
      if (gitDrifted) {
        return [
          {
            action: 'review_reapproval_git_edits',
            actor: 'developer',
            changeId: journal.changeId,
            revision: journal.revision,
            message: `Review Git edits made during interrupted reapproval for "${journal.changeId}".`,
            argv: [
              'missionspec',
              'recover',
              journal.changeId,
              '--transaction',
              journal.transactionId,
              '--accept-git-edits',
            ],
          },
        ];
      }
      return [
        {
          action: 'finish_reapproval_recovery',
          actor: 'developer',
          changeId: journal.changeId,
          revision: journal.revision,
          message: `Complete interrupted reapproval recovery for "${journal.changeId}".`,
          argv: [
            'missionspec',
            'recover',
            journal.changeId,
            '--transaction',
            journal.transactionId,
            '--json',
          ],
        },
      ];
    }

    if (journal.operation === 'reconcile') {
      if (gitDrifted) {
        return [
          {
            action: 'review_reconcile_git_edits',
            actor: 'developer',
            changeId: journal.changeId,
            revision: journal.revision,
            message: `Review Git edits made during interrupted checkpoint reconciliation for "${journal.changeId}".`,
            argv: [
              'missionspec',
              'recover',
              journal.changeId,
              '--transaction',
              journal.transactionId,
              '--accept-git-edits',
            ],
          },
        ];
      }
      return [
        {
          action: 'finish_reconcile_recovery',
          actor: 'developer',
          changeId: journal.changeId,
          revision: journal.revision,
          message: `Complete interrupted checkpoint reconciliation for "${journal.changeId}".`,
          argv: [
            'missionspec',
            'recover',
            journal.changeId,
            '--transaction',
            journal.transactionId,
            '--json',
          ],
        },
      ];
    }
  }

  // 2. Pending planning pauses (A54, A57, A61)
  const pendingPauses = input.pendingPlanningPauses ?? [];
  if (pendingPauses.length > 0) {
    if (pendingPauses.length > 1) {
      return [
        {
          action: 'select_planning_pause',
          actor: 'developer',
          changeId: input.selectedChangeId,
          revision: null,
          message: 'Select which pending planning Pause request to resolve.',
        },
      ];
    }
    const single = pendingPauses[0]!;
    if (single.worktreeMismatch) {
      return [
        {
          action: 'reopen_source_worktree',
          actor: 'developer',
          changeId: input.selectedChangeId,
          revision: null,
          message: `Reopen the source worktree for pending planning request ${single.requestId}.`,
        },
      ];
    }
    if (single.checkoutMismatch) {
      return [
        {
          action: 'reopen_source_checkout',
          actor: 'developer',
          changeId: input.selectedChangeId,
          revision: null,
          message: `Reopen the source checkout for pending planning request ${single.requestId}.`,
        },
      ];
    }
    if (single.state === 'stale_unpublished' || single.state === 'archived_unpublished') {
      return [
        {
          action: 'review_stale_planning_pause',
          actor: 'developer',
          changeId: input.selectedChangeId,
          revision: null,
          message: `Review and dismiss or reuse stale planning Pause request ${single.requestId}.`,
        },
      ];
    }
    return [
      {
        action: 'retry_planning_pause',
        actor: 'developer',
        changeId: input.selectedChangeId,
        revision: null,
        message: `Retry pending planning Pause request ${single.requestId}.`,
      },
    ];
  }

  // 3. Archived detail view has empty nextSteps unless a local planning pause needed A61 above
  if (input.archivedChange) {
    return [];
  }

  // 4. List mode disambiguation (A6)
  if (input.mode === 'list') {
    if (input.activeChanges.length === 0) {
      return [
        {
          action: 'start_discovery',
          actor: 'developer',
          changeId: null,
          revision: null,
          message: 'Start Discovery or create a new change with "missionspec change new <id> --title <text>".',
        },
      ];
    }
    if (input.activeChanges.length > 1) {
      return [
        {
          action: 'select_change',
          actor: 'developer',
          changeId: null,
          revision: null,
          message: `Multiple active changes exist (${input.activeChanges.map((c) => c.id).join(', ')}); select one to continue.`,
        },
      ];
    }
  }

  // 5. Single active change (either in detail mode or sole active change in list mode)
  const target =
    (input.selectedChangeId
      ? input.activeChanges.find((c) => c.id === input.selectedChangeId)
      : input.activeChanges[0]) ?? null;

  if (!target) {
    return [];
  }

  if (
    target.state === 'draft' ||
    target.requiresReapproval ||
    !target.approvedRevision ||
    target.approvedRevision !== target.revision
  ) {
    return [
      {
        action: 'review_and_approve',
        actor: 'developer',
        changeId: target.id,
        revision: target.revision,
        message: `Review the ${target.id} plan and approve this revision.`,
      },
    ];
  }

  if (target.canArchive || target.state === 'ready_to_archive') {
    return [
      {
        action: 'archive_change',
        actor: 'developer',
        changeId: target.id,
        revision: target.revision,
        message: `Preview and archive "${target.id}" at revision ${target.revision}.`,
      },
    ];
  }

  return [
    {
      action: 'resume_task',
      actor: 'agent',
      changeId: target.id,
      revision: target.revision,
      message: `Resume the next eligible task for "${target.id}".`,
    },
  ];
}
