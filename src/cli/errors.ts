export type ExitCode = 0 | 1 | 2 | 3 | 4 | 5;

export const MISSION_SPEC_ERROR_CODES = [
  // Exit 1: Validation or operation failure
  'NOT_INITIALIZED',
  'SCHEMA_UNSUPPORTED',
  'CHANGE_AMBIGUOUS',
  'CRITERION_REMOVAL_UNDECLARED',
  'CRITERION_REMOVAL_INVALID',
  'JOURNEY_REF_INVALID',
  'SPEC_NOT_FOUND',
  'SCHEMA_VALIDATION_FAILED',
  'DUPLICATE_JSON_KEY',
  'TASK_GRAPH_CYCLE',
  'CHANGE_NOT_FOUND',
  'INVALID_PATH',
  'OPERATION_FAILED',
  // Exit 2: Usage error
  'USAGE_ERROR',
  'NON_INTERACTIVE_CONFIRMATION_REQUIRED',
  // Exit 3: Unmet readiness or approval
  'APPROVAL_REQUIRED',
  'REVISION_MISMATCH',
  'TASK_BLOCKED',
  'EVIDENCE_REQUIRED',
  // Exit 4: Conflict or recovery required
  'RECOVERY_REQUIRED',
  'ARCHIVE_CONFLICT',
  'ARCHIVE_WORKTREE_MISMATCH',
  'ARCHIVE_CHECKOUT_MISMATCH',
  'WRITER_ACTIVE',
  'WRITER_STALE',
  'WRITER_SHUTDOWN_UNCONFIRMED',
  'WRITER_CHECKOUT_MISMATCH',
  'WRITER_CHECKOUT_STOPPED',
  'PAUSED_EDITS_PRESENT',
  'HANDOFF_CHECKPOINT_MISSING',
  'HANDOFF_WORKTREE_MISMATCH',
  'HANDOFF_CHECKOUT_MISMATCH',
  'HANDOFF_HEAD_DRIFT',
  'HANDOFF_INDEX_DRIFT',
  'HANDOFF_WORKTREE_DRIFT',
  'PLANNING_WORKTREE_MISMATCH',
  'PLANNING_CHECKOUT_MISMATCH',
  'RECEIPT_CONFLICT',
  'ADAPTER_NOT_READY',
  'WORKTREE_PERMISSION_DENIED',
  'STATUS_SNAPSHOT_BUSY',
  'FILE_CONFLICT',
  'CHANGE_ALREADY_EXISTS',
  // Exit 5: Check failed or unavailable
  'CHECK_FAILED',
  'CHECK_UNAVAILABLE',
  'DIAGNOSE_UNAVAILABLE',
] as const;

export type MissionSpecErrorCode = (typeof MISSION_SPEC_ERROR_CODES)[number];

const EXIT_CODE_BY_ERROR_CODE: Record<MissionSpecErrorCode, Exclude<ExitCode, 0>> = {
  NOT_INITIALIZED: 1,
  SCHEMA_UNSUPPORTED: 1,
  CHANGE_AMBIGUOUS: 1,
  CRITERION_REMOVAL_UNDECLARED: 1,
  CRITERION_REMOVAL_INVALID: 1,
  JOURNEY_REF_INVALID: 1,
  SPEC_NOT_FOUND: 1,
  SCHEMA_VALIDATION_FAILED: 1,
  DUPLICATE_JSON_KEY: 1,
  TASK_GRAPH_CYCLE: 1,
  CHANGE_NOT_FOUND: 1,
  INVALID_PATH: 1,
  OPERATION_FAILED: 1,

  USAGE_ERROR: 2,
  NON_INTERACTIVE_CONFIRMATION_REQUIRED: 2,

  APPROVAL_REQUIRED: 3,
  REVISION_MISMATCH: 3,
  TASK_BLOCKED: 3,
  EVIDENCE_REQUIRED: 3,

  RECOVERY_REQUIRED: 4,
  ARCHIVE_CONFLICT: 4,
  ARCHIVE_WORKTREE_MISMATCH: 4,
  ARCHIVE_CHECKOUT_MISMATCH: 4,
  WRITER_ACTIVE: 4,
  WRITER_STALE: 4,
  WRITER_SHUTDOWN_UNCONFIRMED: 4,
  WRITER_CHECKOUT_MISMATCH: 4,
  WRITER_CHECKOUT_STOPPED: 4,
  PAUSED_EDITS_PRESENT: 4,
  HANDOFF_CHECKPOINT_MISSING: 4,
  HANDOFF_WORKTREE_MISMATCH: 4,
  HANDOFF_CHECKOUT_MISMATCH: 4,
  HANDOFF_HEAD_DRIFT: 4,
  HANDOFF_INDEX_DRIFT: 4,
  HANDOFF_WORKTREE_DRIFT: 4,
  PLANNING_WORKTREE_MISMATCH: 4,
  PLANNING_CHECKOUT_MISMATCH: 4,
  RECEIPT_CONFLICT: 4,
  ADAPTER_NOT_READY: 4,
  WORKTREE_PERMISSION_DENIED: 4,
  STATUS_SNAPSHOT_BUSY: 4,
  FILE_CONFLICT: 4,
  CHANGE_ALREADY_EXISTS: 4,

  CHECK_FAILED: 5,
  CHECK_UNAVAILABLE: 5,
  DIAGNOSE_UNAVAILABLE: 5,
};

export interface CliErrorItem {
  code: MissionSpecErrorCode;
  message: string;
  path?: string;
  relatedIds?: string[];
}

export function exitCodeForErrorCode(code: MissionSpecErrorCode): Exclude<ExitCode, 0> {
  return EXIT_CODE_BY_ERROR_CODE[code] ?? 1;
}

export class MissionSpecError extends Error {
  public readonly code: MissionSpecErrorCode;
  public readonly exitCode: Exclude<ExitCode, 0>;
  public readonly path?: string;
  public readonly relatedIds?: string[];
  public readonly data?: unknown;
  public readonly additionalErrors: CliErrorItem[];

  constructor(
    code: MissionSpecErrorCode,
    message: string,
    options?: {
      path?: string;
      relatedIds?: string[];
      exitCode?: Exclude<ExitCode, 0>;
      data?: unknown;
      additionalErrors?: CliErrorItem[];
    },
  ) {
    super(message);
    this.name = 'MissionSpecError';
    this.code = code;
    this.exitCode = options?.exitCode ?? exitCodeForErrorCode(code);
    this.path = options?.path;
    this.relatedIds = options?.relatedIds;
    this.data = options?.data;
    this.additionalErrors = options?.additionalErrors ?? [];
  }

  toErrorItems(): CliErrorItem[] {
    const primary: CliErrorItem = {
      code: this.code,
      message: this.message,
      ...(this.path !== undefined ? { path: this.path } : {}),
      ...(this.relatedIds && this.relatedIds.length > 0
        ? { relatedIds: [...this.relatedIds] }
        : {}),
    };
    return [primary, ...this.additionalErrors];
  }
}
