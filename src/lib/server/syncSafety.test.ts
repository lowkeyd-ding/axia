import { describe, expect, it } from 'vitest';
import { evaluateSyncSafety } from './syncSafety';

describe('server sync safety', () => {
  it('rejects catastrophic empty overwrites', () => {
    expect(evaluateSyncSafety({ currentRevision: 4, requestedRevision: 5, previousRecordCount: 30, nextRecordCount: 0 })).toBe('empty_overwrite');
  });

  it('rejects stale writers after the first server revision', () => {
    expect(evaluateSyncSafety({ currentRevision: 4, requestedRevision: 4, previousRecordCount: 30, nextRecordCount: 29 })).toBe('revision_conflict');
  });

  it('rejects unversioned updates to an existing ledger', () => {
    expect(evaluateSyncSafety({ currentRevision: 1, previousRecordCount: 1, nextRecordCount: 1 })).toBe('revision_conflict');
  });

  it('accepts legacy local data on a brand-new account', () => {
    expect(evaluateSyncSafety({ currentRevision: 0, requestedRevision: 12, previousRecordCount: 0, nextRecordCount: 30 })).toBe('ok');
  });
});
