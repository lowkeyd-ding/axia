import type { Account, Position, Snapshot, Trade, Transfer, PriceSnapshot, CashAdjustment } from '@/types';
import type { FxRates } from '@/lib/fx';
import { getBusinessDate } from './businessDate';
import { buildDirtyAuditReport } from '@/lib/dirtyAudit';
import { buildMissingMonthEndSnapshots } from '@/lib/monthEndSnapshots';

export interface CleanupResult {
  report: ReturnType<typeof buildDirtyAuditReport>;
  rebuiltSnapshots: Snapshot[];
}

export async function cleanupAndRebuildData(input: {
  accounts: Account[];
  positions: Position[];
  snapshots: Snapshot[];
  trades: Trade[];
  transfers: Transfer[];
  priceSnapshots: PriceSnapshot[];
  fxRates: FxRates;
  cashAdjustments?: CashAdjustment[];
}): Promise<CleanupResult> {
  const report = buildDirtyAuditReport(input);
  const rebuiltSnapshots = buildMissingMonthEndSnapshots({ ...input, date: getBusinessDate() });
  return { report, rebuiltSnapshots };
}
