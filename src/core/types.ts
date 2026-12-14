import type { MissionSpecErrorCode } from '../cli/errors.js';
import type { HostFamily } from '../cli/terminal.js';

export type CheckoutIdentity =
  | { kind: 'branch'; ref: string }
  | { kind: 'detached'; oid: string };

export interface ContextRef {
  id: string;
  uri: string;
  version?: string;
}

export interface MissionSpecConfig {
  schemaVersion: 1;
  repositoryFormatVersion: 1;
  hosts: HostFamily[];
  contextRefs?: ContextRef[];
}

export interface ManagedSkillFileEntry {
  path: string;
  sha256: string;
}

export interface ManagedSkillsManifest {
  schemaVersion: 1;
  packageVersion: string;
  files: ManagedSkillFileEntry[];
}

export interface ChangeRecord {
  schemaVersion: 1;
  id: string;
  title: string;
  createdAt: string;
}

export interface JourneyRef {
  producerId: string;
  journeyId: string;
}

export type EvidenceMode = 'runnable' | 'manual' | 'none';

export interface CanonicalCriterion {
  id: string;
  description: string;
  evidenceMode: EvidenceMode;
  journeyRefs?: JourneyRef[];
}

export interface PlanCriterion extends CanonicalCriterion {
  checkIds?: string[];
}

export interface CanonicalRequirement {
  id: string;
  title: string;
  statement: string;
  criteria: CanonicalCriterion[];
}

export interface PlanRequirement {
  id: string;
  title: string;
  statement: string;
  criteria: PlanCriterion[];
}

export interface CanonicalSpecFile {
  schemaVersion: 1;
  capability: string;
  requirements: CanonicalRequirement[];
}

export interface RemovedCriterionDeclaration {
  criterionId: string;
  reason: string;
}

export type RequirementEdit =
  | {
      op: 'add';
      capability: string;
      requirementId: string;
      requirement: PlanRequirement;
    }
  | {
      op: 'replace';
      capability: string;
      requirementId: string;
      expectedDigest: string;
      requirement: PlanRequirement;
      removedCriteria?: RemovedCriterionDeclaration[];
    }
  | {
      op: 'retire';
      capability: string;
      requirementId: string;
      expectedDigest: string;
    };

export interface RequirementsFile {
  schemaVersion: 1;
  edits: RequirementEdit[];
}

export interface TaskItem {
  id: string;
  title: string;
  criteria: string[];
  dependsOn: string[];
  infrastructureReason?: string;
}

export type CheckDefinition =
  | {
      id: string;
      runner?: 'local';
      argv: string[];
      cwd: string;
      timeoutSeconds: number;
    }
  | {
      id: string;
      runner: 'liftoff';
      timeoutSeconds: number;
      journeyRef: {
        producerId: 'liftoff';
        journeyId: string;
      };
    };

export interface TasksFile {
  schemaVersion: 1;
  tasks: TaskItem[];
  checks: CheckDefinition[];
}

export interface ApprovalRecord {
  schemaVersion: 1;
  changeId: string;
  revision: string;
  approvedAt: string;
  actorLabel: string;
  reapprovalKind?: 'restored_revision';
  transactionId?: string;
  sourceCheckpointId?: string;
  targetCheckpointId?: string;
}

export type TaskProgressState = 'pending' | 'in_progress' | 'done' | 'blocked';

export interface TaskProgressEntry {
  state: TaskProgressState;
  updatedAt: string;
  note?: string;
}

export interface ImplementationStartedMarker {
  firstGrantId: string;
  sourceWorktreeId: string;
  firstRevision: string;
  firstGeneration: number;
  startedAt: string;
}

export interface ProgressRecord {
  schemaVersion: 1;
  changeId: string;
  revision: string;
  implementationStarted?: ImplementationStartedMarker;
  tasks: Record<string, TaskProgressEntry>;
}

export type AttemptState = 'pending' | 'passed' | 'failed' | 'unavailable';

export interface EvidenceAttemptRecord {
  schemaVersion: 1;
  attemptId: string;
  attemptNumber: number;
  changeId: string;
  revision: string;
  checkId: string;
  criterionIds: string[];
  runner: 'local' | 'liftoff';
  headSha: string;
  treeDigest: string;
  startedAt: string;
  finishedAt?: string;
  state: AttemptState;
  reason?: string;
  result?: {
    elapsedMs?: number;
    exitCode?: number;
    logDigest?: string;
    producerId?: string;
    producerResultId?: string;
    evidenceRef?: string;
  };
}

export interface EvidenceAttestationRecord {
  schemaVersion: 1;
  recordId: string;
  sequence: number;
  changeId: string;
  revision: string;
  criterionId: string;
  method: 'manual';
  outcome: 'passed' | 'failed';
  recordedAt: string;
  headSha: string;
  treeDigest: string;
  actorLabel: string;
  reason: string;
}

export interface WriterOwner {
  changeId: string;
  sessionId: string;
  host: string;
  revision: string;
  sourceCheckout: CheckoutIdentity;
  editState: 'active' | 'checkout_stopped';
  firstObservedCheckout?: CheckoutIdentity;
  acquiredAt: string;
  adapterInstanceId?: string;
}

export interface WriterRecord {
  schemaVersion: 1;
  sourceWorktreeId: string;
  generation: number;
  owner: WriterOwner | null;
}

export interface GrantReceiptRecord {
  schemaVersion: 1;
  transactionId: string;
  claimKind: 'first' | 'handoff' | 'takeover';
  grantId: string;
  sourceWorktreeId: string;
  sourceCheckout: CheckoutIdentity;
  generation: number;
  changeId: string;
  revision: string;
  receiverHost: string;
  receiverSessionId: string;
  adapterInstanceId?: string;
  issuedAt: string;
}

export interface HandoffReservationEntry {
  checkpointId: string;
  revision: string;
  writerGeneration: number;
  savedHead: string | null;
  sourceCheckout: CheckoutIdentity;
  requiresReapproval: boolean;
  protectedPaths: string[];
  taskPaths: string[];
}

export interface HandoffsFile {
  schemaVersion: 1;
  sourceWorktreeId: string;
  entries: Record<string, HandoffReservationEntry>;
}

export interface IndexStageEntry {
  stage: number;
  mode: string;
  oid: string;
}

export interface IndexPathObservation {
  present: boolean;
  entries: IndexStageEntry[];
  intentToAdd?: boolean;
  unmerged?: boolean;
}

export interface WorkingPathObservation {
  kind: 'absent' | 'regular' | 'symlink';
  mode?: string;
  sha256?: string;
}

export interface ImplementCheckpointRecord {
  schemaVersion: 1;
  kind: 'implement';
  checkpointId: string;
  parentCheckpointId?: string;
  changeId: string;
  revision: string;
  observedDraftDigest: string;
  requiresReapproval: boolean;
  reason?: 'head_changed' | 'reapproved';
  sourceWorktreeId: string;
  sourceCheckout: CheckoutIdentity;
  writerGeneration: number;
  taskCursor: string | null;
  headSha: string | null;
  previousHead?: string | null;
  indexLayer: Record<string, IndexPathObservation>;
  workingLayer: Record<string, WorkingPathObservation>;
  nextAction?: string;
  createdAt: string;
}

export interface PlanningReceiptEntry {
  sourceCheckout: CheckoutIdentity;
  payloadDigest: string;
  checkpointId: string;
  updatedAt: string;
}

export interface PlanningCheckpointRecord {
  schemaVersion: 1;
  kind: 'planning';
  checkpointId: string;
  changeId: string;
  step: 'draft' | 'review';
  draftDigest: string;
  openQuestion: string | null;
  nextAction: string;
  updatedAt: string;
  receipts: Record<string, PlanningReceiptEntry>;
}

export interface DiscoveryReceiptEntry extends PlanningReceiptEntry {
  topicId: string;
}

export interface DiscoveryCheckpointRecord {
  schemaVersion: 1;
  kind: 'discovery';
  topicId: string;
  checkpointId: string;
  title: string;
  updatedAt: string;
  question: string;
  findings: string[];
  openQuestions: string[];
  evidenceRefs: string[];
  nextAction: string;
  observedRevision?: string | null;
  continuedByChangeId?: string | null;
  receipts: Record<string, DiscoveryReceiptEntry>;
}

export interface PendingPlanningRecord {
  schemaVersion: 1;
  state: 'pending' | 'acknowledged' | 'dismissed';
  requestId: string;
  operation: 'discovery_create' | 'discovery_update' | 'draft' | 'review';
  targetId: string;
  sourceWorktreeId: string;
  sourceCheckout: CheckoutIdentity;
  expectedCheckpointId: string | null;
  draftDigest?: string | null;
  question?: string | null;
  nextAction: string;
  payloadDigest: string;
  rawRequest: Record<string, unknown>;
  receipt?: {
    topicId?: string;
    checkpointId: string;
    updatedAt: string;
  };
  observedWinnerCheckpointId?: string | null;
}

export interface InitJournalEntry {
  path: string;
  operation: 'create' | 'update' | 'keep';
  priorOwnership: 'absent' | 'managed' | 'unmanaged';
  priorHash: string | null;
  targetHash: string;
  state: 'planned' | 'installing' | 'verified';
}

export interface InitJournalRecord {
  schemaVersion: 1;
  operation: 'init';
  transactionFormatVersion: 1;
  transactionId: string;
  sourceWorktreeId: string;
  candidateDigest: string;
  selectedFamilies: HostFamily[];
  entries: InitJournalEntry[];
}

export interface JournalFileEntry {
  path: string;
  priorHash: string | null;
  nextHash: string | null;
  stagingPath?: string | null;
  backupPath?: string | null;
}

export interface NumberedGitDecision {
  decisionNumber: number;
  priorDecisionNumber: number;
  reviewedGitDigest: string;
  targetCheckpointId: string;
  checkpointBytesBase64: string;
  reservationEntry?: HandoffReservationEntry;
}

export interface TransactionJournalRecord {
  schemaVersion: 1;
  transactionFormatVersion: 1;
  transactionId: string;
  operation: 'archive' | 'claim' | 'pause' | 'reapproval' | 'reconcile';
  claimKind?: 'first' | 'handoff' | 'takeover';
  pauseKind?: 'sender' | 'capture_release';
  reapprovalKind?: 'restored_revision';
  changeId: string;
  fromRevision?: string;
  revision: string;
  phase: string;
  sourceWorktreeId: string;
  sourceCheckout: CheckoutIdentity;
  expectedOwner: WriterOwner | null;
  expectedGeneration: number;
  expectedPriorGeneration?: number;
  previousGrantId?: string;
  grantId?: string;
  receiverHost?: string;
  receiverSessionId?: string;
  adapterInstanceId?: string;
  sourceCheckpointId?: string | null;
  targetCheckpointId?: string | null;
  checkpointPayloadBase64?: string;
  checkpointSha256?: string;
  observedDraftDigest?: string;
  requiresReapproval?: boolean;
  shutdownReceiptId?: string;
  shutdownProofId?: string;
  planningRecordDigest?: string | null;
  entries: JournalFileEntry[];
  decisions?: NumberedGitDecision[];
}

export interface ValidationFinding {
  severity: 'error' | 'warning';
  code: MissionSpecErrorCode;
  message: string;
  path?: string;
  relatedIds?: string[];
}

export type ChangeLifecycleState =
  | 'draft'
  | 'approved'
  | 'implementing'
  | 'ready_to_archive'
  | 'transaction_running'
  | 'recovery_required'
  | 'archived';

export type CriterionVerificationState =
  | 'not_required'
  | 'missing'
  | 'pending'
  | 'stale'
  | 'passed'
  | 'failed'
  | 'unavailable';

export interface NextStepItem {
  action: string;
  actor: 'developer' | 'agent';
  changeId: string | null;
  revision: string | null;
  message: string;
  argv?: string[];
}
