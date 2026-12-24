import type { CloudSyncData } from '@/lib/sync';

export const PORTFOLIO_COLLECTIONS = [
  'accounts', 'positions', 'snapshots', 'trades', 'transfers', 'targetAllocations',
  'lots', 'priceSnapshots', 'economicEvents', 'cashAdjustments',
] as const;

export function durableRecordCount(data: CloudSyncData) {
  return PORTFOLIO_COLLECTIONS.reduce((sum, key) => sum + (data[key]?.length || 0), 0);
}

export function evaluateSyncSafety(input: {
  currentRevision: number;
  requestedRevision?: number;
  previousRecordCount: number;
  nextRecordCount: number;
  allowEmptyOverwrite?: boolean;
}): 'ok' | 'revision_conflict' | 'empty_overwrite' {
  if (input.currentRevision > 0
    && input.requestedRevision !== input.currentRevision + 1) return 'revision_conflict';
  if (input.previousRecordCount > 0
    && input.nextRecordCount === 0
    && !input.allowEmptyOverwrite) return 'empty_overwrite';
  return 'ok';
}
