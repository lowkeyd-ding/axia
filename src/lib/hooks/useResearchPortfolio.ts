'use client';

import { useMemo } from 'react';
import { useAppStore } from '@/lib/store';
import type { AssetType } from '@/types';
import { ASSET_TYPES, ASSET_TYPE_CONFIG } from '@/types';
import { useFxRates } from '@/lib/hooks/useFxRates';
import { useValuation } from '@/components/MarketHistory';
import { usePnLStats } from '@/lib/hooks/usePnLStats';
import { convertToAccountCNY, getPositionCurrency } from '@/lib/fx';
import { buildDashboardSummary } from '@/lib/dashboard';
import { portfolioBrief } from '@/lib/portfolioBrief';

export function useResearchPortfolio(masked=false) {
  const {accounts,positions,snapshots,targetAllocations,_syncStatus,_syncError}=useAppStore();
  const activeTargetAllocation=targetAllocations[0];
  const { rates, valuation: fxRates, loading: fxLoading } = useFxRates();
  const valuation = useValuation();
  const {transfers} = valuation;
  const stats = usePnLStats();
  const pnlStats = useMemo(()=>({daily:stats.daily,monthly:stats.monthly,yearly:stats.yearly}),[stats]);
  const dashboard = useMemo(() => buildDashboardSummary({
    accounts,
    positions,
    snapshots,
    transfers,
    pnlStats,
    syncStatus: _syncStatus,
    syncError: _syncError,
    priceUpdatedAt: null,
    dataQuality: {complete: snapshots[0]?.dataQuality?.complete ?? true, issues: []},
    fxRates,
  }), [accounts, positions, snapshots, transfers, pnlStats, _syncStatus, _syncError, fxRates]);

  const assetAllocations = useMemo(() => {
    const allocationMap = new Map<string, { type: AssetType; name: string; value: number }>();
    ASSET_TYPES.forEach((type) => allocationMap.set(type, { type, name: ASSET_TYPE_CONFIG[type].label, value: 0 }));


    accounts.forEach((account) => {
      const cash = allocationMap.get('bank_cash');
      if (cash) cash.value += convertToAccountCNY(account.balance, account.currency || 'CNY', 'CNY', fxRates);
    });
    positions.forEach((position) => {
      const account = accounts.find((a) => a.id === position.accountId);
      if (!account) return;
      const value = convertToAccountCNY(position.currentPrice * position.quantity, getPositionCurrency(position.symbol, position.assetType, position.currency, account.currency || 'CNY'), 'CNY', fxRates);
      const existing = allocationMap.get(position.assetType);
      if (existing) existing.value += value;
    });

    const totalValue = Array.from(allocationMap.values()).reduce((sum, item) => sum + item.value, 0);
    return Array.from(allocationMap.values())
      .map((item) => ({ type: item.type, name: item.name, value: item.value, percentage: totalValue > 0 ? (item.value / totalValue) * 100 : 0 }));
  }, [accounts, positions, fxRates]);

  const brief = useMemo(() => !masked ? portfolioBrief({
    positions, accounts, rates:fxRates, allocation:assetAllocations,
    target:activeTargetAllocation, pnl:pnlStats, missing:dashboard.health.missingMonthEndSnapshots,
    complete:dashboard.health.dataQuality.complete,
  }) : null, [masked, positions, accounts, fxRates, assetAllocations, activeTargetAllocation, pnlStats, dashboard.health]);
  return {brief,assetAllocations,pnlStats,yearLines:stats.yearLines,fxRates,fxLoading,transfers,rates,valuation};
}
