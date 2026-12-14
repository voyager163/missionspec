import * as fs from 'node:fs';
import * as path from 'node:path';
import { MissionSpecError } from '../cli/errors.js';
import { computeApplicationTreeDigest } from './git-observer.js';
import { observePendingTransactions } from './journal.js';
import { type NextStepsInput, computeNextSteps } from './next-steps.js';
import { loadCanonicalSpecsMap, validateChangeDirectory } from './planner.js';
import { readJsonSync } from './record-store.js';
import { resolveWorkspace } from './root-resolver.js';
import type {
  ApprovalRecord,
  ChangeLifecycleState,
  ChangeRecord,
  CheckoutIdentity,
  CriterionVerificationState,
  DiscoveryCheckpointRecord,
  EvidenceAttemptRecord,
  EvidenceAttestationRecord,
  ImplementCheckpointRecord,
  NextStepItem,
  PendingPlanningRecord,
  PlanningCheckpointRecord,
  ProgressRecord,
  RequirementsFile,
  TasksFile,
  ValidationFinding,
} from './types.js';

export interface StatusChangeSummary {
  id: string;
  title: string;
  state: ChangeLifecycleState;
  diagnostics?: ValidationFinding[];
}

export interface StatusCriterionItem {
  id: string;
  requirementId: string;
  capability: string;
  evidenceMode: 'runnable' | 'manual' | 'none';
  state: CriterionVerificationState;
  checkIds: string[];
  journeyRefs: Array<{ producerId: string; journeyId: string }>;
  resolution: 'resolved' | 'unresolved' | 'unchecked';
}

export interface StatusTaskItem {
  id: string;
  title: string;
  state: 'pending' | 'in_progress' | 'done' | 'blocked';
  dependsOn: string[];
  criteria: string[];
  note?: string;
}

export interface StatusReadiness {
  canImplement: boolean;
  canArchive: boolean;
  blockers: ValidationFinding[];
}

export interface StatusDetailData {
  id: string;
  title: string;
  state: ChangeLifecycleState;
  sourceWorktreeId: string | null;
  sourceCheckout: CheckoutIdentity;
  revision: string | null;
  approvedRevision: string | null;
  draftDigest: string;
  taskCursor: string | null;
  tasks: StatusTaskItem[];
  criteria: StatusCriterionItem[];
  readiness: StatusReadiness;
  pendingPlanningPauses: unknown[];
  recovery: unknown | null;
  archiveRecovery: unknown | null;
  planningCheckpoint?: {
    checkpointId: string;
    step: 'draft' | 'review';
    draftDigest: string;
    openQuestion: string | null;
    nextAction: string;
  } | null;
  nextSteps: NextStepItem[];
}

export interface StatusListData {
  sourceWorktreeId: string | null;
  sourceCheckout: CheckoutIdentity;
  changes: StatusChangeSummary[];
  pendingPlanningPauses: unknown[];
  recovery: unknown | null;
  archiveRecovery: unknown | null;
  nextSteps: NextStepItem[];
}

export interface StatusTopicsData {
  sourceWorktreeId: string | null;
  sourceCheckout: CheckoutIdentity;
  topics: Array<{
    topicId: string;
    checkpointId: string;
    title: string;
    updatedAt: string;
    nextAction: string;
  }>;
  pendingPlanningPauses: unknown[];
}

function loadPendingPlanningPauses(missionSpecGitDir: string): PendingPlanningRecord[] {
  const dir = path.join(missionSpecGitDir, 'pending-planning');
  if (!fs.existsSync(dir)) {
    return [];
  }
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const records: PendingPlanningRecord[] = [];
  for (const f of files) {
    try {
      const rec = readJsonSync<PendingPlanningRecord>('pending-planning', path.join(dir, f));
      if (rec.state === 'pending') {
        records.push(rec);
      }
    } catch {
      // Ignore or surface in inspection
    }
  }
  return records;
}

function computeTaskCursor(
  tasksFile: TasksFile | null,
  progress: ProgressRecord | null,
  approvedRevision: string | null,
): { taskCursor: string | null; taskItems: StatusTaskItem[]; allDone: boolean } {
  if (!tasksFile) {
    return { taskCursor: null, taskItems: [], allDone: false };
  }

  const progressMatchesRevision =
    progress && approvedRevision && progress.revision === approvedRevision;
  const stateById = new Map<string, { state: StatusTaskItem['state']; note?: string }>();

  for (const t of tasksFile.tasks) {
    const pEntry = progressMatchesRevision ? progress.tasks[t.id] : undefined;
    stateById.set(t.id, {
      state: pEntry?.state ?? 'pending',
      note: pEntry?.note,
    });
  }

  const taskItems: StatusTaskItem[] = tasksFile.tasks.map((t) => {
    const s = stateById.get(t.id)!;
    return {
      id: t.id,
      title: t.title,
      state: s.state,
      dependsOn: t.dependsOn,
      criteria: t.criteria,
      ...(s.note ? { note: s.note } : {}),
    };
  });

  // 1. In-progress task comes first
  const inProgress = taskItems.find((t) => t.state === 'in_progress');
  if (inProgress) {
    return { taskCursor: inProgress.id, taskItems, allDone: false };
  }

  // 2. First unblocked pending task in declaration order
  for (const t of taskItems) {
    if (t.state === 'pending') {
      const depsDone = t.dependsOn.every((depId) => stateById.get(depId)?.state === 'done');
      if (depsDone) {
        return { taskCursor: t.id, taskItems, allDone: false };
      }
    }
  }

  const allDone = taskItems.length > 0 && taskItems.every((t) => t.state === 'done');
  return { taskCursor: null, taskItems, allDone };
}

function evaluateCriteriaEvidence(
  changeDirAbs: string,
  reqsFile: RequirementsFile | null,
  approvedRevision: string | null,
  currentTreeDigest: string,
): StatusCriterionItem[] {
  if (!reqsFile) return [];

  // Load attempts and manual attestations if present
  const attemptsDir = path.join(changeDirAbs, 'evidence', 'attempts');
  const attempts: EvidenceAttemptRecord[] = [];
  if (fs.existsSync(attemptsDir)) {
    for (const f of fs.readdirSync(attemptsDir).filter((x) => x.endsWith('.json')).sort()) {
      try {
        attempts.push(
          readJsonSync<EvidenceAttemptRecord>('evidence-attempt', path.join(attemptsDir, f)),
        );
      } catch {
        // Ignore malformed
      }
    }
  }

  const evidenceDir = path.join(changeDirAbs, 'evidence');
  const attestations: EvidenceAttestationRecord[] = [];
  if (fs.existsSync(evidenceDir)) {
    for (const f of fs.readdirSync(evidenceDir).filter((x) => x.endsWith('.json')).sort()) {
      try {
        attestations.push(
          readJsonSync<EvidenceAttestationRecord>(
            'evidence-attestation',
            path.join(evidenceDir, f),
          ),
        );
      } catch {
        // Ignore malformed
      }
    }
  }

  const result: StatusCriterionItem[] = [];

  for (const edit of reqsFile.edits) {
    if (edit.op === 'retire') continue;
    for (const crit of edit.requirement.criteria) {
      let state: CriterionVerificationState = 'missing';

      if (crit.evidenceMode === 'none') {
        state = 'not_required';
      } else if (crit.evidenceMode === 'manual') {
        const matchingAttestations = attestations.filter((a) => a.criterionId === crit.id);
        if (matchingAttestations.length === 0) {
          state = 'missing';
        } else {
          const currentAttestations = matchingAttestations
            .filter((a) => a.revision === approvedRevision && a.treeDigest === currentTreeDigest)
            .sort((a, b) => b.sequence - a.sequence);
          if (currentAttestations.length > 0) {
            state = currentAttestations[0]!.outcome;
          } else {
            state = 'stale';
          }
        }
      } else {
        // runnable
        const checkIds = crit.checkIds ?? [];
        if (checkIds.length === 0) {
          state = 'missing';
        } else {
          const checkStates: CriterionVerificationState[] = [];
          for (const chkId of checkIds) {
            const forCheck = attempts.filter((a) => a.checkId === chkId);
            if (forCheck.length === 0) {
              checkStates.push('missing');
              continue;
            }
            const currentForCheck = forCheck
              .filter((a) => a.revision === approvedRevision && a.treeDigest === currentTreeDigest)
              .sort((a, b) => b.attemptNumber - a.attemptNumber);
            if (currentForCheck.length === 0) {
              checkStates.push('stale');
            } else {
              checkStates.push(currentForCheck[0]!.state);
            }
          }
          if (checkStates.includes('failed')) state = 'failed';
          else if (checkStates.includes('unavailable')) state = 'unavailable';
          else if (checkStates.includes('pending')) state = 'pending';
          else if (checkStates.includes('missing')) state = 'missing';
          else if (checkStates.includes('stale')) state = 'stale';
          else state = 'passed';
        }
      }

      result.push({
        id: crit.id,
        requirementId: edit.requirementId,
        capability: edit.capability,
        evidenceMode: crit.evidenceMode,
        state,
        checkIds: crit.checkIds ?? [],
        journeyRefs: crit.journeyRefs ?? [],
        resolution: 'unchecked',
      });
    }
  }

  return result;
}

export async function executeStatusTopics(cwd: string): Promise<StatusTopicsData> {
  const ws = await resolveWorkspace(cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath)) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }

  const discoveryDir = path.join(ws.missionSpecRoot, 'discovery');
  const topics: StatusTopicsData['topics'] = [];
  if (fs.existsSync(discoveryDir)) {
    const entries = fs
      .readdirSync(discoveryDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name)
      .sort();

    for (const dirName of entries) {
      const cpPath = path.join(discoveryDir, dirName, 'checkpoint.json');
      if (fs.existsSync(cpPath)) {
        try {
          const rec = readJsonSync<DiscoveryCheckpointRecord>('discovery-checkpoint', cpPath);
          topics.push({
            topicId: rec.topicId,
            checkpointId: rec.checkpointId,
            title: rec.title,
            updatedAt: rec.updatedAt,
            nextAction: rec.nextAction,
          });
        } catch {
          // Ignore malformed topic
        }
      }
    }
  }

  const pendingPlanningPauses = loadPendingPlanningPauses(ws.missionSpecGitDir).filter(
    (p) => p.operation === 'discovery_create' || p.operation === 'discovery_update',
  );

  return {
    sourceWorktreeId: ws.sourceWorktreeId,
    sourceCheckout: ws.sourceCheckout,
    topics,
    pendingPlanningPauses,
  };
}

export async function executeStatus(
  cwd: string,
  changeIdArg?: string,
): Promise<StatusListData | StatusDetailData> {
  const ws = await resolveWorkspace(cwd);
  if (!ws.initialized || !fs.existsSync(ws.configPath)) {
    throw new MissionSpecError(
      'NOT_INITIALIZED',
      'MissionSpec is not initialized in this repository. Run "missionspec init" first.',
    );
  }

  const txObs = await observePendingTransactions(ws.missionSpecGitDir);
  const pendingTx =
    txObs.kind === 'none'
      ? null
      : {
          disposition: (txObs.kind === 'live' ? 'running' : 'interrupted') as
            | 'running'
            | 'interrupted',
          journal: txObs.journal,
        };

  const recoveryObj = pendingTx
    ? {
        operation: pendingTx.journal.operation,
        disposition: pendingTx.disposition,
        transactionId: pendingTx.journal.transactionId,
        sourceWorktreeId: pendingTx.journal.sourceWorktreeId,
        changeId: pendingTx.journal.changeId,
        revision: pendingTx.journal.revision,
        ...(pendingTx.journal.fromRevision
          ? { fromRevision: pendingTx.journal.fromRevision }
          : {}),
        phase: pendingTx.journal.phase,
        allowedActions:
          pendingTx.disposition === 'running'
            ? []
            : [`finish_${pendingTx.journal.operation}_recovery`],
      }
    : null;

  const archiveRecoveryObj =
    recoveryObj && recoveryObj.operation === 'archive' ? recoveryObj : null;

  const pendingPlanning = loadPendingPlanningPauses(ws.missionSpecGitDir);
  const canonical = loadCanonicalSpecsMap(ws.missionSpecRoot);
  const currentTreeDigest = await computeApplicationTreeDigest(ws.worktreeRoot);

  // If changeIdArg is passed, check if it is in archive/ first
  if (changeIdArg) {
    const cleanId = changeIdArg.trim();
    const activeChangeDir = path.join(ws.missionSpecRoot, 'changes', cleanId);
    const archivedChangeDir = path.join(ws.missionSpecRoot, 'archive', cleanId);

    if (!fs.existsSync(activeChangeDir) && fs.existsSync(archivedChangeDir)) {
      const changeRec = readJsonSync<ChangeRecord>(
        'change',
        path.join(archivedChangeDir, 'change.json'),
      );
      const approvalPath = path.join(archivedChangeDir, 'approval.json');
      const approval = fs.existsSync(approvalPath)
        ? readJsonSync<ApprovalRecord>('approval', approvalPath)
        : null;
      const relevantPauses = pendingPlanning
        .filter((p) => p.targetId === cleanId)
        .map((p) => ({
          requestId: p.requestId,
          targetId: p.targetId,
          state: 'archived_unpublished' as const,
          canRetry: false,
        }));

      const nextSteps = computeNextSteps({
        mode: 'detail',
        selectedChangeId: cleanId,
        activeChanges: [],
        archivedChange: {
          id: cleanId,
          revision: approval?.revision ?? null,
        },
        pendingTransaction: pendingTx,
        pendingPlanningPauses: relevantPauses,
      });

      return {
        id: cleanId,
        title: changeRec.title,
        state: 'archived',
        sourceWorktreeId: ws.sourceWorktreeId,
        sourceCheckout: ws.sourceCheckout,
        revision: approval?.revision ?? null,
        approvedRevision: approval?.revision ?? null,
        draftDigest: approval?.revision ?? '',
        taskCursor: null,
        tasks: [],
        criteria: [],
        readiness: {
          canImplement: false,
          canArchive: false,
          blockers: [],
        },
        pendingPlanningPauses: relevantPauses,
        recovery: recoveryObj,
        archiveRecovery: archiveRecoveryObj,
        nextSteps,
      };
    }
  }

  // Enumerate active changes
  const changesDir = path.join(ws.missionSpecRoot, 'changes');
  const changeDirs = fs.existsSync(changesDir)
    ? fs
        .readdirSync(changesDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => d.name)
        .sort()
    : [];

  // Include change from pending Archive journal if already moved (A17)
  if (
    pendingTx &&
    pendingTx.journal.operation === 'archive' &&
    !changeDirs.includes(pendingTx.journal.changeId)
  ) {
    changeDirs.push(pendingTx.journal.changeId);
    changeDirs.sort();
  }

  const summaries: StatusChangeSummary[] = [];
  const activeMetaForNextSteps: NextStepsInput['activeChanges'] = [];

  for (const cid of changeDirs) {
    const dirAbs = path.join(ws.missionSpecRoot, 'changes', cid);
    const archivedAbs = path.join(ws.missionSpecRoot, 'archive', cid);
    const effectiveDir = fs.existsSync(dirAbs) ? dirAbs : archivedAbs;

    let title = cid;
    try {
      const cRec = readJsonSync<ChangeRecord>('change', path.join(effectiveDir, 'change.json'));
      title = cRec.title;
    } catch {
      // Malformed change.json: keep cid as title without crashing list mode
    }

    if (pendingTx && pendingTx.journal.changeId === cid) {
      const txState: ChangeLifecycleState =
        pendingTx.disposition === 'running' ? 'transaction_running' : 'recovery_required';
      summaries.push({ id: cid, title, state: txState });
      activeMetaForNextSteps.push({
        id: cid,
        title,
        state: txState,
        revision: pendingTx.journal.revision,
        approvedRevision: pendingTx.journal.revision,
        canImplement: false,
        canArchive: false,
        requiresReapproval: false,
      });
      continue;
    }

    try {
      const val = validateChangeDirectory(ws.missionSpecRoot, cid, canonical);
      const approvalPath = path.join(effectiveDir, 'approval.json');
      const approval = fs.existsSync(approvalPath)
        ? readJsonSync<ApprovalRecord>('approval', approvalPath)
        : null;
      const progressPath = path.join(effectiveDir, 'progress.json');
      const progress = fs.existsSync(progressPath)
        ? readJsonSync<ProgressRecord>('progress', progressPath)
        : null;
      const cpPath = path.join(effectiveDir, 'checkpoint.json');
      const checkpoint = fs.existsSync(cpPath)
        ? readJsonSync<ImplementCheckpointRecord>('checkpoint', cpPath)
        : null;

      const reqsPath = path.join(effectiveDir, 'requirements.json');
      const reqsFile = fs.existsSync(reqsPath)
        ? readJsonSync<RequirementsFile>('requirements', reqsPath)
        : null;
      const tasksPath = path.join(effectiveDir, 'tasks.json');
      const tasksFile = fs.existsSync(tasksPath)
        ? readJsonSync<TasksFile>('tasks', tasksPath)
        : null;

      const approvedRevision = approval?.revision ?? null;
      const requiresReapproval = Boolean(checkpoint?.requiresReapproval);
      const isApprovedCurrent =
        val.valid &&
        Boolean(val.revision) &&
        approvedRevision === val.revision &&
        !requiresReapproval &&
        (tasksFile?.tasks.length ?? 0) > 0;

      const { allDone } = computeTaskCursor(tasksFile, progress, approvedRevision);
      const critItems = evaluateCriteriaEvidence(
        effectiveDir,
        reqsFile,
        approvedRevision,
        currentTreeDigest,
      );
      const allCriteriaSatisfied =
        critItems.length > 0 &&
        critItems.every((c) => c.state === 'passed' || c.state === 'not_required');

      let state: ChangeLifecycleState = 'draft';
      if (isApprovedCurrent) {
        if (allDone && allCriteriaSatisfied) {
          state = 'ready_to_archive';
        } else if (progress?.implementationStarted) {
          state = 'implementing';
        } else {
          state = 'approved';
        }
      }

      summaries.push({
        id: cid,
        title,
        state,
        ...(val.findings.length > 0 ? { diagnostics: val.findings } : {}),
      });
      activeMetaForNextSteps.push({
        id: cid,
        title,
        state,
        revision: val.revision,
        approvedRevision,
        canImplement: isApprovedCurrent,
        canArchive: state === 'ready_to_archive',
        requiresReapproval,
      });
    } catch (err) {
      const msErr = err as MissionSpecError;
      summaries.push({
        id: cid,
        title,
        state: 'draft',
        diagnostics: [
          {
            severity: 'error',
            code: msErr.code ?? 'SCHEMA_VALIDATION_FAILED',
            message: msErr.message,
            path: `.missionspec/changes/${cid}`,
          },
        ],
      });
      activeMetaForNextSteps.push({
        id: cid,
        title,
        state: 'draft',
        revision: null,
        approvedRevision: null,
        canImplement: false,
        canArchive: false,
        requiresReapproval: false,
      });
    }
  }

  if (!changeIdArg) {
    const nextSteps = computeNextSteps({
      mode: 'list',
      selectedChangeId: null,
      activeChanges: activeMetaForNextSteps,
      pendingTransaction: pendingTx,
      pendingPlanningPauses: pendingPlanning.map((p) => ({
        requestId: p.requestId,
        targetId: p.targetId,
        state: 'pending' as const,
        canRetry: true,
        worktreeMismatch: p.sourceWorktreeId !== ws.sourceWorktreeId,
        checkoutMismatch: JSON.stringify(p.sourceCheckout) !== JSON.stringify(ws.sourceCheckout),
      })),
    });

    return {
      sourceWorktreeId: ws.sourceWorktreeId,
      sourceCheckout: ws.sourceCheckout,
      changes: summaries,
      pendingPlanningPauses: pendingPlanning,
      recovery: recoveryObj,
      archiveRecovery: archiveRecoveryObj,
      nextSteps,
    };
  }

  const targetId = changeIdArg.trim();
  const dirAbs = path.join(ws.missionSpecRoot, 'changes', targetId);
  if (!fs.existsSync(dirAbs)) {
    throw new MissionSpecError(
      'CHANGE_NOT_FOUND',
      `Change "${targetId}" was not found in .missionspec/changes/ or .missionspec/archive/.`,
      { relatedIds: [targetId] },
    );
  }

  const val = validateChangeDirectory(ws.missionSpecRoot, targetId, canonical);
  const changeRec = readJsonSync<ChangeRecord>('change', path.join(dirAbs, 'change.json'));
  const reqsFile = readJsonSync<RequirementsFile>(
    'requirements',
    path.join(dirAbs, 'requirements.json'),
  );
  const tasksFile = readJsonSync<TasksFile>('tasks', path.join(dirAbs, 'tasks.json'));

  const approvalPath = path.join(dirAbs, 'approval.json');
  const approval = fs.existsSync(approvalPath)
    ? readJsonSync<ApprovalRecord>('approval', approvalPath)
    : null;
  const progressPath = path.join(dirAbs, 'progress.json');
  const progress = fs.existsSync(progressPath)
    ? readJsonSync<ProgressRecord>('progress', progressPath)
    : null;
  const cpPath = path.join(dirAbs, 'checkpoint.json');
  const checkpoint = fs.existsSync(cpPath)
    ? readJsonSync<ImplementCheckpointRecord>('checkpoint', cpPath)
    : null;
  const planningCpPath = path.join(dirAbs, 'planning-checkpoint.json');
  const planningCp = fs.existsSync(planningCpPath)
    ? readJsonSync<PlanningCheckpointRecord>('planning-checkpoint', planningCpPath)
    : null;

  const approvedRevision = approval?.revision ?? null;
  const requiresReapproval = Boolean(checkpoint?.requiresReapproval);
  const { taskCursor, taskItems, allDone } = computeTaskCursor(
    tasksFile,
    progress,
    approvedRevision,
  );
  const criteriaItems = evaluateCriteriaEvidence(
    dirAbs,
    reqsFile,
    approvedRevision,
    currentTreeDigest,
  );

  const blockers: ValidationFinding[] = [...val.findings];
  if (!approvedRevision) {
    blockers.push({
      severity: 'error',
      code: 'APPROVAL_REQUIRED',
      message: `Change "${targetId}" has not been approved yet.`,
      path: `.missionspec/changes/${targetId}/approval.json`,
      relatedIds: [targetId],
    });
  } else if (approvedRevision !== val.revision) {
    blockers.push({
      severity: 'error',
      code: 'REVISION_MISMATCH',
      message: `Plan revision (${val.revision ?? 'invalid'}) differs from approved revision (${approvedRevision}).`,
      path: `.missionspec/changes/${targetId}/approval.json`,
      relatedIds: [targetId],
    });
  } else if (requiresReapproval) {
    blockers.push({
      severity: 'error',
      code: 'APPROVAL_REQUIRED',
      message: `Checkpoint "${checkpoint?.checkpointId}" requires developer reapproval before resuming or archiving.`,
      path: `.missionspec/changes/${targetId}/checkpoint.json`,
      relatedIds: [targetId],
    });
  }

  const canImplement =
    val.valid &&
    Boolean(val.revision) &&
    approvedRevision === val.revision &&
    !requiresReapproval &&
    tasksFile.tasks.length > 0 &&
    !pendingTx;

  const allCriteriaSatisfied =
    criteriaItems.length > 0 &&
    criteriaItems.every((c) => c.state === 'passed' || c.state === 'not_required');

  const canArchive = canImplement && allDone && allCriteriaSatisfied;

  let detailState: ChangeLifecycleState = 'draft';
  if (pendingTx && pendingTx.journal.changeId === targetId) {
    detailState =
      pendingTx.disposition === 'running' ? 'transaction_running' : 'recovery_required';
  } else if (canArchive) {
    detailState = 'ready_to_archive';
  } else if (canImplement) {
    detailState = progress?.implementationStarted ? 'implementing' : 'approved';
  }

  const relevantPauses = pendingPlanning.filter((p) => p.targetId === targetId);
  const nextSteps = computeNextSteps({
    mode: 'detail',
    selectedChangeId: targetId,
    activeChanges: [
      {
        id: targetId,
        title: changeRec.title,
        state: detailState,
        revision: val.revision,
        approvedRevision,
        canImplement,
        canArchive,
        requiresReapproval,
      },
    ],
    pendingTransaction: pendingTx,
    pendingPlanningPauses: relevantPauses.map((p) => ({
      requestId: p.requestId,
      targetId: p.targetId,
      state: 'pending' as const,
      canRetry: true,
      worktreeMismatch: p.sourceWorktreeId !== ws.sourceWorktreeId,
      checkoutMismatch: JSON.stringify(p.sourceCheckout) !== JSON.stringify(ws.sourceCheckout),
    })),
  });

  return {
    id: targetId,
    title: changeRec.title,
    state: detailState,
    sourceWorktreeId: ws.sourceWorktreeId,
    sourceCheckout: ws.sourceCheckout,
    revision: val.revision,
    approvedRevision,
    draftDigest: val.draftDigest,
    taskCursor,
    tasks: taskItems,
    criteria: criteriaItems,
    readiness: {
      canImplement,
      canArchive,
      blockers,
    },
    pendingPlanningPauses: relevantPauses,
    recovery: recoveryObj,
    archiveRecovery: archiveRecoveryObj,
    ...(planningCp
      ? {
          planningCheckpoint: {
            checkpointId: planningCp.checkpointId,
            step: planningCp.step,
            draftDigest: planningCp.draftDigest,
            openQuestion: planningCp.openQuestion,
            nextAction: planningCp.nextAction,
          },
        }
      : {}),
    nextSteps,
  };
}
