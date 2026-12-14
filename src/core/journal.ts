import * as fs from 'node:fs';
import * as path from 'node:path';
import { MissionSpecError } from '../cli/errors.js';
import { isLockCurrentlyHeld } from './locks.js';
import { readJsonSync, writeJsonAtomicSync } from './record-store.js';
import type { InitJournalRecord, TransactionJournalRecord } from './types.js';

export function getInitJournalPath(missionSpecGitDir: string): string {
  return path.join(missionSpecGitDir, 'init.json');
}

export function readInitJournal(missionSpecGitDir: string): InitJournalRecord | null {
  const p = getInitJournalPath(missionSpecGitDir);
  if (!fs.existsSync(p)) {
    return null;
  }
  return readJsonSync<InitJournalRecord>('init-journal', p);
}

export function writeInitJournal(missionSpecGitDir: string, record: InitJournalRecord): void {
  const p = getInitJournalPath(missionSpecGitDir);
  writeJsonAtomicSync('init-journal', p, record);
}

export function retireInitJournal(missionSpecGitDir: string): void {
  const p = getInitJournalPath(missionSpecGitDir);
  if (fs.existsSync(p)) {
    fs.unlinkSync(p);
  }
}

export function getTransactionJournalPath(missionSpecGitDir: string, txId: string): string {
  return path.join(missionSpecGitDir, 'journals', `${txId}.json`);
}

export function listTransactionJournals(missionSpecGitDir: string): TransactionJournalRecord[] {
  const dir = path.join(missionSpecGitDir, 'journals');
  if (!fs.existsSync(dir)) {
    return [];
  }
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  return files.map((f) =>
    readJsonSync<TransactionJournalRecord>('transaction-journal', path.join(dir, f)),
  );
}

export function writeTransactionJournal(
  missionSpecGitDir: string,
  missionSpecRoot: string,
  journal: TransactionJournalRecord,
): void {
  const gitPath = getTransactionJournalPath(missionSpecGitDir, journal.transactionId);
  writeJsonAtomicSync('transaction-journal', gitPath, journal);

  // Mirror to .missionspec/.runtime/journals/ if .missionspec exists on this branch
  if (fs.existsSync(missionSpecRoot)) {
    const mirrorPath = path.join(
      missionSpecRoot,
      '.runtime',
      'journals',
      `${journal.transactionId}.json`,
    );
    writeJsonAtomicSync('transaction-journal', mirrorPath, journal);
  }
}

export function retireTransactionJournal(
  missionSpecGitDir: string,
  missionSpecRoot: string,
  txId: string,
): void {
  const gitPath = getTransactionJournalPath(missionSpecGitDir, txId);
  if (fs.existsSync(gitPath)) {
    fs.unlinkSync(gitPath);
  }
  const mirrorPath = path.join(missionSpecRoot, '.runtime', 'journals', `${txId}.json`);
  if (fs.existsSync(mirrorPath)) {
    fs.unlinkSync(mirrorPath);
  }
}

export type TransactionObservationState =
  | { kind: 'none' }
  | { kind: 'live'; journal: TransactionJournalRecord }
  | { kind: 'interrupted'; journal: TransactionJournalRecord };

/**
 * Observes pending transactions under A25 and A29 rules:
 * - If a transaction journal exists and its transaction-specific lock (`transactions/<txId>.lock`)
 *   is currently held by a live PID across bracketed reads, returns `live`.
 * - If `writer.lock` or `archive.lock` is held by an unrelated process without a matching live
 *   transaction lock after bounded retries, throws `STATUS_SNAPSHOT_BUSY` (exit 4).
 * - If no lock is held and the journal is stable across bracketed reads, returns `interrupted`.
 */
export async function observePendingTransactions(
  missionSpecGitDir: string,
  options?: { maxRetries?: number; retryDelayMs?: number },
): Promise<TransactionObservationState> {
  const maxRetries = options?.maxRetries ?? 4;
  const retryDelayMs = options?.retryDelayMs ?? 20;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const beforeList = listTransactionJournals(missionSpecGitDir);
    const writerBusy = isLockCurrentlyHeld(missionSpecGitDir, { kind: 'writer' });
    const archiveBusy = isLockCurrentlyHeld(missionSpecGitDir, { kind: 'archive' });

    if (beforeList.length === 0) {
      if (!writerBusy && !archiveBusy) {
        return { kind: 'none' };
      }
      // Writer or archive lock is busy; wait briefly and retry
      await new Promise((r) => setTimeout(r, retryDelayMs));
      continue;
    }

    const tx = beforeList[0]!;
    const txLockHeld = isLockCurrentlyHeld(missionSpecGitDir, {
      kind: 'transaction',
      targetId: tx.transactionId,
    });
    const afterList = listTransactionJournals(missionSpecGitDir);
    const afterTx = afterList[0];

    // Verify stable header across observation
    if (
      !afterTx ||
      afterTx.transactionId !== tx.transactionId ||
      afterTx.phase !== tx.phase
    ) {
      await new Promise((r) => setTimeout(r, retryDelayMs));
      continue;
    }

    if (txLockHeld) {
      return { kind: 'live', journal: afterTx };
    }

    if (writerBusy || archiveBusy) {
      // Unrelated lock holder while journal's own transaction lock is NOT held (A29)
      await new Promise((r) => setTimeout(r, retryDelayMs));
      continue;
    }

    return { kind: 'interrupted', journal: afterTx };
  }

  throw new MissionSpecError(
    'STATUS_SNAPSHOT_BUSY',
    'Worktree lock is busy with an unconfirmed or unrelated operation; retry status query.',
  );
}
