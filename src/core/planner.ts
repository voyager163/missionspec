import * as fs from 'node:fs';
import * as path from 'node:path';
import { MissionSpecError } from '../cli/errors.js';
import { computeChangeDigests, computeRequirementDigest } from './digest.js';
import { readJsonSync } from './record-store.js';
import type {
  CanonicalCriterion,
  CanonicalRequirement,
  CanonicalSpecFile,
  ChangeRecord,
  PlanCriterion,
  RequirementsFile,
  TaskItem,
  TasksFile,
  ValidationFinding,
} from './types.js';

export interface ChangeValidationResult {
  changeId: string;
  valid: boolean;
  revision: string | null;
  draftDigest: string;
  findings: ValidationFinding[];
  readyTaskIds: string[];
}

export function sortValidationFindings(findings: ValidationFinding[]): ValidationFinding[] {
  return [...findings].sort((a, b) => {
    const pathA = a.path ?? '';
    const pathB = b.path ?? '';
    if (pathA !== pathB) return pathA < pathB ? -1 : 1;
    const idA = a.relatedIds?.[0] ?? '';
    const idB = b.relatedIds?.[0] ?? '';
    if (idA !== idB) return idA < idB ? -1 : 1;
    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    return a.message < b.message ? -1 : a.message > b.message ? 1 : 0;
  });
}

/**
 * Validates the task dependency graph (including disconnected subgraphs) for cycles and missing
 * dependencies, and computes the deterministic topological order using declaration order as tie-breaker.
 */
export function validateTaskGraph(
  tasks: readonly TaskItem[],
  tasksFilePath: string,
): { findings: ValidationFinding[]; orderedTaskIds: string[]; cycleTaskIds: string[] } {
  const findings: ValidationFinding[] = [];
  const taskById = new Map<string, TaskItem>();
  const indexById = new Map<string, number>();

  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i]!;
    if (taskById.has(t.id)) {
      findings.push({
        severity: 'error',
        code: 'SCHEMA_VALIDATION_FAILED',
        message: `Duplicate task ID "${t.id}" in tasks.json.`,
        path: tasksFilePath,
        relatedIds: [t.id],
      });
    } else {
      taskById.set(t.id, t);
      indexById.set(t.id, i);
    }
  }

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const id of taskById.keys()) {
    inDegree.set(id, 0);
    dependents.set(id, []);
  }

  for (const t of taskById.values()) {
    for (const depId of t.dependsOn) {
      if (depId === t.id) {
        findings.push({
          severity: 'error',
          code: 'TASK_GRAPH_CYCLE',
          message: `Task "${t.id}" depends on itself.`,
          path: tasksFilePath,
          relatedIds: [t.id],
        });
        continue;
      }
      if (!taskById.has(depId)) {
        findings.push({
          severity: 'error',
          code: 'SCHEMA_VALIDATION_FAILED',
          message: `Task "${t.id}" depends on unknown task ID "${depId}".`,
          path: tasksFilePath,
          relatedIds: [t.id, depId],
        });
        continue;
      }
      inDegree.set(t.id, (inDegree.get(t.id) ?? 0) + 1);
      dependents.get(depId)!.push(t.id);
    }
  }

  // Kahn's algorithm with declaration-order priority queue
  const ready: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) {
      ready.push(id);
    }
  }
  ready.sort((a, b) => (indexById.get(a) ?? 0) - (indexById.get(b) ?? 0));

  const orderedTaskIds: string[] = [];
  while (ready.length > 0) {
    const currentId = ready.shift()!;
    orderedTaskIds.push(currentId);
    for (const nextId of dependents.get(currentId) ?? []) {
      const nextDeg = (inDegree.get(nextId) ?? 1) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) {
        ready.push(nextId);
        ready.sort((a, b) => (indexById.get(a) ?? 0) - (indexById.get(b) ?? 0));
      }
    }
  }

  const cycleTaskIds: string[] = [];
  if (orderedTaskIds.length < taskById.size) {
    const visitedSet = new Set(orderedTaskIds);
    for (const id of taskById.keys()) {
      if (!visitedSet.has(id)) {
        cycleTaskIds.push(id);
      }
    }
    findings.push({
      severity: 'error',
      code: 'TASK_GRAPH_CYCLE',
      message: `Dependency cycle detected in task graph involving task(s): ${cycleTaskIds.join(', ')}.`,
      path: tasksFilePath,
      relatedIds: cycleTaskIds,
    });
  }

  return { findings, orderedTaskIds, cycleTaskIds };
}

export function loadCanonicalSpecsMap(missionSpecRoot: string): {
  specsByCapability: Map<string, CanonicalSpecFile>;
  reqById: Map<string, { capability: string; req: CanonicalRequirement; digest: string }>;
  critById: Map<string, { capability: string; reqId: string; crit: CanonicalCriterion }>;
  findings: ValidationFinding[];
} {
  const specsByCapability = new Map<string, CanonicalSpecFile>();
  const reqById = new Map<string, { capability: string; req: CanonicalRequirement; digest: string }>();
  const critById = new Map<
    string,
    { capability: string; reqId: string; crit: CanonicalCriterion }
  >();
  const findings: ValidationFinding[] = [];

  const specsDir = path.join(missionSpecRoot, 'specs');
  if (!fs.existsSync(specsDir)) {
    return { specsByCapability, reqById, critById, findings };
  }

  const files = fs
    .readdirSync(specsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  for (const file of files) {
    const expectedCap = file.slice(0, -'.json'.length);
    const relPath = `.missionspec/specs/${file}`;
    const absPath = path.join(specsDir, file);
    try {
      const spec = readJsonSync<CanonicalSpecFile>('canonical-spec', absPath, relPath);
      if (spec.capability !== expectedCap) {
        findings.push({
          severity: 'error',
          code: 'SCHEMA_VALIDATION_FAILED',
          message: `Canonical spec capability "${spec.capability}" does not match filename "${relPath}".`,
          path: relPath,
        });
      }
      specsByCapability.set(spec.capability, spec);

      for (const req of spec.requirements) {
        if (reqById.has(req.id)) {
          findings.push({
            severity: 'error',
            code: 'SCHEMA_VALIDATION_FAILED',
            message: `Duplicate canonical requirement ID "${req.id}" in "${relPath}".`,
            path: relPath,
            relatedIds: [req.id],
          });
        } else {
          reqById.set(req.id, {
            capability: spec.capability,
            req,
            digest: computeRequirementDigest(req),
          });
        }
        for (const crit of req.criteria) {
          if (critById.has(crit.id)) {
            findings.push({
              severity: 'error',
              code: 'SCHEMA_VALIDATION_FAILED',
              message: `Duplicate canonical criterion ID "${crit.id}" in "${relPath}".`,
              path: relPath,
              relatedIds: [crit.id],
            });
          } else {
            critById.set(crit.id, {
              capability: spec.capability,
              reqId: req.id,
              crit,
            });
          }
        }
      }
    } catch (err: unknown) {
      if (err instanceof MissionSpecError) {
        findings.push({
          severity: 'error',
          code: err.code,
          message: err.message,
          path: err.path ?? relPath,
          relatedIds: err.relatedIds,
        });
      } else {
        findings.push({
          severity: 'error',
          code: 'SCHEMA_VALIDATION_FAILED',
          message: String(err),
          path: relPath,
        });
      }
    }
  }

  return { specsByCapability, reqById, critById, findings };
}

export function validateChangeDirectory(
  missionSpecRoot: string,
  changeId: string,
  canonicalContext?: ReturnType<typeof loadCanonicalSpecsMap>,
): ChangeValidationResult {
  const canonical = canonicalContext ?? loadCanonicalSpecsMap(missionSpecRoot);
  const findings: ValidationFinding[] = [...canonical.findings];
  const changeDirRel = `.missionspec/changes/${changeId}`;
  const changeDirAbs = path.join(missionSpecRoot, 'changes', changeId);

  if (!fs.existsSync(changeDirAbs)) {
    throw new MissionSpecError(
      'CHANGE_NOT_FOUND',
      `Change "${changeId}" does not exist at ${changeDirRel}.`,
      { path: changeDirRel, relatedIds: [changeId] },
    );
  }

  const changeJsonRel = `${changeDirRel}/change.json`;
  const proposalMdRel = `${changeDirRel}/proposal.md`;
  const reqsJsonRel = `${changeDirRel}/requirements.json`;
  const tasksJsonRel = `${changeDirRel}/tasks.json`;

  // 1. Validate change.json
  const changeJsonAbs = path.join(changeDirAbs, 'change.json');
  if (!fs.existsSync(changeJsonAbs)) {
    findings.push({
      severity: 'error',
      code: 'SCHEMA_VALIDATION_FAILED',
      message: 'Missing required change.json.',
      path: changeJsonRel,
      relatedIds: [changeId],
    });
  } else {
    try {
      const changeRec = readJsonSync<ChangeRecord>('change', changeJsonAbs, changeJsonRel);
      if (changeRec.id !== changeId) {
        findings.push({
          severity: 'error',
          code: 'SCHEMA_VALIDATION_FAILED',
          message: `change.json id "${changeRec.id}" does not match directory "${changeId}".`,
          path: changeJsonRel,
          relatedIds: [changeId, changeRec.id],
        });
      }
    } catch (err) {
      const msErr = err as MissionSpecError;
      findings.push({
        severity: 'error',
        code: msErr.code ?? 'SCHEMA_VALIDATION_FAILED',
        message: msErr.message,
        path: changeJsonRel,
      });
    }
  }

  // 2. Validate proposal.md
  const proposalAbs = path.join(changeDirAbs, 'proposal.md');
  if (!fs.existsSync(proposalAbs)) {
    findings.push({
      severity: 'error',
      code: 'SCHEMA_VALIDATION_FAILED',
      message: 'Missing required proposal.md.',
      path: proposalMdRel,
      relatedIds: [changeId],
    });
  } else if (fs.readFileSync(proposalAbs, 'utf8').trim().length === 0) {
    findings.push({
      severity: 'error',
      code: 'SCHEMA_VALIDATION_FAILED',
      message: 'proposal.md must not be empty.',
      path: proposalMdRel,
      relatedIds: [changeId],
    });
  }

  // 3. Validate requirements.json and tasks.json
  let reqsFile: RequirementsFile | null = null;
  let tasksFile: TasksFile | null = null;

  const reqsAbs = path.join(changeDirAbs, 'requirements.json');
  if (!fs.existsSync(reqsAbs)) {
    findings.push({
      severity: 'error',
      code: 'SCHEMA_VALIDATION_FAILED',
      message: 'Missing required requirements.json.',
      path: reqsJsonRel,
      relatedIds: [changeId],
    });
  } else {
    try {
      reqsFile = readJsonSync<RequirementsFile>('requirements', reqsAbs, reqsJsonRel);
    } catch (err) {
      const msErr = err as MissionSpecError;
      findings.push({
        severity: 'error',
        code: msErr.code ?? 'SCHEMA_VALIDATION_FAILED',
        message: msErr.message,
        path: reqsJsonRel,
      });
    }
  }

  const tasksAbs = path.join(changeDirAbs, 'tasks.json');
  if (!fs.existsSync(tasksAbs)) {
    findings.push({
      severity: 'error',
      code: 'SCHEMA_VALIDATION_FAILED',
      message: 'Missing required tasks.json.',
      path: tasksJsonRel,
      relatedIds: [changeId],
    });
  } else {
    try {
      tasksFile = readJsonSync<TasksFile>('tasks', tasksAbs, tasksJsonRel);
    } catch (err) {
      const msErr = err as MissionSpecError;
      findings.push({
        severity: 'error',
        code: msErr.code ?? 'SCHEMA_VALIDATION_FAILED',
        message: msErr.message,
        path: tasksJsonRel,
      });
    }
  }

  let readyTaskIds: string[] = [];

  if (reqsFile && tasksFile) {
    // Index checks in tasks.json
    const checksById = new Map<string, TasksFile['checks'][number]>();
    for (const chk of tasksFile.checks) {
      if (checksById.has(chk.id)) {
        findings.push({
          severity: 'error',
          code: 'SCHEMA_VALIDATION_FAILED',
          message: `Duplicate check ID "${chk.id}" in tasks.json.`,
          path: tasksJsonRel,
          relatedIds: [chk.id],
        });
      } else {
        checksById.set(chk.id, chk);
      }
    }

    // Validate requirement edits, criterion IDs, check bindings (A2), and criterion removals (A5)
    const editedReqIds = new Set<string>();
    const activeCriteriaById = new Map<string, PlanCriterion>();

    for (const edit of reqsFile.edits) {
      if (editedReqIds.has(edit.requirementId)) {
        findings.push({
          severity: 'error',
          code: 'ARCHIVE_CONFLICT',
          message: `Contradictory multiple edits targeting requirement "${edit.requirementId}" in requirements.json.`,
          path: reqsJsonRel,
          relatedIds: [edit.requirementId],
        });
        continue;
      }
      editedReqIds.add(edit.requirementId);

      const existingCanonical = canonical.reqById.get(edit.requirementId);

      if (edit.op === 'add') {
        if (edit.requirement.id !== edit.requirementId) {
          findings.push({
            severity: 'error',
            code: 'SCHEMA_VALIDATION_FAILED',
            message: `Requirement ID "${edit.requirement.id}" does not match edit.requirementId "${edit.requirementId}".`,
            path: reqsJsonRel,
            relatedIds: [edit.requirementId],
          });
        }
        if (existingCanonical) {
          findings.push({
            severity: 'error',
            code: 'ARCHIVE_CONFLICT',
            message: `Cannot add requirement "${edit.requirementId}" because it already exists in canonical capability "${existingCanonical.capability}".`,
            path: reqsJsonRel,
            relatedIds: [edit.requirementId],
          });
        }
      } else if (edit.op === 'replace') {
        if (edit.requirement.id !== edit.requirementId) {
          findings.push({
            severity: 'error',
            code: 'SCHEMA_VALIDATION_FAILED',
            message: `Requirement ID "${edit.requirement.id}" does not match edit.requirementId "${edit.requirementId}".`,
            path: reqsJsonRel,
            relatedIds: [edit.requirementId],
          });
        }
        if (!existingCanonical || existingCanonical.capability !== edit.capability) {
          findings.push({
            severity: 'error',
            code: 'ARCHIVE_CONFLICT',
            message: `Cannot replace requirement "${edit.requirementId}": not found in canonical capability "${edit.capability}".`,
            path: reqsJsonRel,
            relatedIds: [edit.requirementId],
          });
        } else {
          if (existingCanonical.digest !== edit.expectedDigest) {
            findings.push({
              severity: 'error',
              code: 'ARCHIVE_CONFLICT',
              message: `Canonical baseline expectedDigest mismatch for requirement "${edit.requirementId}".`,
              path: reqsJsonRel,
              relatedIds: [edit.requirementId],
            });
          }

          // A5: Explicit removal of an acceptance criterion
          const canonicalCritIds = new Set(existingCanonical.req.criteria.map((c) => c.id));
          const replacementCritIds = new Set(edit.requirement.criteria.map((c) => c.id));
          const omittedCritIds = new Set<string>();
          for (const cid of canonicalCritIds) {
            if (!replacementCritIds.has(cid)) {
              omittedCritIds.add(cid);
            }
          }

          const declaredRemovals = edit.removedCriteria ?? [];
          const declaredSet = new Set<string>();

          for (const rem of declaredRemovals) {
            if (declaredSet.has(rem.criterionId)) {
              findings.push({
                severity: 'error',
                code: 'CRITERION_REMOVAL_INVALID',
                message: `Duplicate removedCriteria declaration for "${rem.criterionId}".`,
                path: reqsJsonRel,
                relatedIds: [edit.requirementId, rem.criterionId],
              });
              continue;
            }
            declaredSet.add(rem.criterionId);

            if (!canonicalCritIds.has(rem.criterionId)) {
              findings.push({
                severity: 'error',
                code: 'CRITERION_REMOVAL_INVALID',
                message: `removedCriteria references unknown criterion "${rem.criterionId}" not in canonical requirement "${edit.requirementId}".`,
                path: reqsJsonRel,
                relatedIds: [edit.requirementId, rem.criterionId],
              });
            } else if (replacementCritIds.has(rem.criterionId)) {
              findings.push({
                severity: 'error',
                code: 'CRITERION_REMOVAL_INVALID',
                message: `removedCriteria declares "${rem.criterionId}", which is still retained in the replacement requirement.`,
                path: reqsJsonRel,
                relatedIds: [edit.requirementId, rem.criterionId],
              });
            }
          }

          for (const omittedId of omittedCritIds) {
            if (!declaredSet.has(omittedId)) {
              findings.push({
                severity: 'error',
                code: 'CRITERION_REMOVAL_UNDECLARED',
                message: `Canonical criterion "${omittedId}" was omitted from replacement of "${edit.requirementId}" without a removedCriteria declaration.`,
                path: reqsJsonRel,
                relatedIds: [edit.requirementId, omittedId],
              });
            }
          }
        }
      } else if (edit.op === 'retire') {
        if (!existingCanonical || existingCanonical.capability !== edit.capability) {
          findings.push({
            severity: 'error',
            code: 'ARCHIVE_CONFLICT',
            message: `Cannot retire requirement "${edit.requirementId}": not found in canonical capability "${edit.capability}".`,
            path: reqsJsonRel,
            relatedIds: [edit.requirementId],
          });
        } else if (existingCanonical.digest !== edit.expectedDigest) {
          findings.push({
            severity: 'error',
            code: 'ARCHIVE_CONFLICT',
            message: `Canonical baseline expectedDigest mismatch for retiring requirement "${edit.requirementId}".`,
            path: reqsJsonRel,
            relatedIds: [edit.requirementId],
          });
        }
      }

      if (edit.op === 'add' || edit.op === 'replace') {
        for (const crit of edit.requirement.criteria) {
          if (activeCriteriaById.has(crit.id)) {
            findings.push({
              severity: 'error',
              code: 'SCHEMA_VALIDATION_FAILED',
              message: `Duplicate criterion ID "${crit.id}" in requirements.json.`,
              path: reqsJsonRel,
              relatedIds: [edit.requirementId, crit.id],
            });
          } else {
            activeCriteriaById.set(crit.id, crit);
          }

          // Check foreign canonical collision on criterion ID
          const existingCrit = canonical.critById.get(crit.id);
          if (existingCrit && existingCrit.reqId !== edit.requirementId) {
            findings.push({
              severity: 'error',
              code: 'ARCHIVE_CONFLICT',
              message: `Criterion ID "${crit.id}" already belongs to canonical requirement "${existingCrit.reqId}".`,
              path: reqsJsonRel,
              relatedIds: [crit.id, existingCrit.reqId],
            });
          }

          // Validate journeyRefs uniqueness (A2)
          const seenPairs = new Set<string>();
          for (const jRef of crit.journeyRefs ?? []) {
            const pairKey = `${jRef.producerId}:${jRef.journeyId}`;
            if (seenPairs.has(pairKey)) {
              findings.push({
                severity: 'error',
                code: 'JOURNEY_REF_INVALID',
                message: `Duplicate journeyRef "${pairKey}" on criterion "${crit.id}".`,
                path: reqsJsonRel,
                relatedIds: [crit.id],
              });
            }
            seenPairs.add(pairKey);
          }

          // Validate evidenceMode vs checkIds (A2)
          const checkIds = crit.checkIds ?? [];
          if (crit.evidenceMode === 'runnable') {
            if (checkIds.length === 0) {
              findings.push({
                severity: 'error',
                code: 'SCHEMA_VALIDATION_FAILED',
                message: `Runnable criterion "${crit.id}" requires at least one checkId in checkIds.`,
                path: reqsJsonRel,
                relatedIds: [crit.id],
              });
            }
            for (const cid of checkIds) {
              const chk = checksById.get(cid);
              if (!chk) {
                findings.push({
                  severity: 'error',
                  code: 'SCHEMA_VALIDATION_FAILED',
                  message: `Criterion "${crit.id}" references unknown checkId "${cid}".`,
                  path: reqsJsonRel,
                  relatedIds: [crit.id, cid],
                });
              } else if (chk.runner === 'liftoff') {
                const expectedPair = `${chk.journeyRef.producerId}:${chk.journeyRef.journeyId}`;
                if (!seenPairs.has(expectedPair)) {
                  findings.push({
                    severity: 'error',
                    code: 'JOURNEY_REF_INVALID',
                    message: `Criterion "${crit.id}" mapped to Liftoff check "${chk.id}" must include matching journeyRef "${expectedPair}".`,
                    path: reqsJsonRel,
                    relatedIds: [crit.id, chk.id],
                  });
                }
              }
            }
          } else if (checkIds.length > 0) {
            findings.push({
              severity: 'error',
              code: 'SCHEMA_VALIDATION_FAILED',
              message: `Criterion "${crit.id}" with evidenceMode "${crit.evidenceMode}" must not declare checkIds.`,
              path: reqsJsonRel,
              relatedIds: [crit.id],
            });
          }
        }
      }
    }

    // Validate tasks & criterion coverage
    const coveredCriteria = new Set<string>();
    for (const task of tasksFile.tasks) {
      if (task.criteria.length === 0 && !task.infrastructureReason) {
        findings.push({
          severity: 'error',
          code: 'SCHEMA_VALIDATION_FAILED',
          message: `Task "${task.id}" has no mapped criteria and no infrastructureReason.`,
          path: tasksJsonRel,
          relatedIds: [task.id],
        });
      }
      for (const cid of task.criteria) {
        if (!activeCriteriaById.has(cid)) {
          findings.push({
            severity: 'error',
            code: 'SCHEMA_VALIDATION_FAILED',
            message: `Task "${task.id}" references unknown criterion ID "${cid}".`,
            path: tasksJsonRel,
            relatedIds: [task.id, cid],
          });
        } else {
          coveredCriteria.add(cid);
        }
      }
    }

    for (const cid of activeCriteriaById.keys()) {
      if (!coveredCriteria.has(cid)) {
        findings.push({
          severity: 'error',
          code: 'SCHEMA_VALIDATION_FAILED',
          message: `Criterion "${cid}" is not mapped to any task in tasks.json.`,
          path: tasksJsonRel,
          relatedIds: [cid],
        });
      }
    }

    const graphResult = validateTaskGraph(tasksFile.tasks, tasksJsonRel);
    findings.push(...graphResult.findings);

    if (graphResult.cycleTaskIds.length === 0) {
      const taskSet = new Set(tasksFile.tasks.map((t) => t.id));
      readyTaskIds = tasksFile.tasks
        .filter((t) => t.dependsOn.every((d) => taskSet.has(d)) && t.dependsOn.length === 0)
        .map((t) => t.id);
    }
  }

  const digests = computeChangeDigests(changeDirAbs);
  const sortedFindings = sortValidationFindings(findings);
  const hasErrors = sortedFindings.some((f) => f.severity === 'error');

  return {
    changeId,
    valid: !hasErrors && digests.isCompleteAndValid,
    revision: !hasErrors && digests.isCompleteAndValid ? digests.revision : digests.revision,
    draftDigest: digests.draftDigest,
    findings: sortedFindings,
    readyTaskIds,
  };
}
