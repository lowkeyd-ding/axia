'use client';

import Icon from '@/components/Icon';

import { useState, useMemo } from 'react';
import { getBusinessDate, ledgerDate } from '@/lib/businessDate';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Area,
  AreaChart,
} from 'recharts';
import { useAppStore } from '@/lib/store';
import { ASSET_TYPES, ASSET_TYPE_CONFIG, type AssetType, type Snapshot, type PositionValue } from '@/types';
import { useValuation } from '@/components/MarketHistory';
import { historyRate } from '@/lib/marketHistory';
import { useFxRates } from '@/lib/hooks/useFxRates';
import { holdingsIncludingClosed, quantityAtDate, historicalPrice } from '@/lib/returnEngine';
import { convertToAccountCNY, getPositionCurrency, rateOf, validRate } from '@/lib/fx';
import { formatCurrency, formatDualCurrency, formatPercent } from '@/utils/format';
import { computeCashFlowAdjustedPerformance } from '@/lib/performance';
import { buildSnapshotAtDate, unrecordedMonthEnds } from '@/lib/monthEndSnapshots';
import { cleanupAndRebuildData } from '@/lib/auditCleanup';

interface FormData {
  date: string;
  note: string;
}

export default function SnapshotsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { accounts, positions, addSnapshot, deleteSnapshot } = useAppStore();
  const {snapshots,trades,transfers,cashAdjustments,prices:priceSnapshots,history}=useValuation();
  const { rates: fxRates } = useFxRates();
  const [isModalOpen, setIsModalOpen] = useState(() => searchParams.get('new') === '1' && accounts.length > 0);
  const [selectedSnapshot, setSelectedSnapshot] = useState<Snapshot | null>(null);
  const [compareSnapshot, setCompareSnapshot] = useState<Snapshot | null>(null);
  const [formData, setFormData] = useState<FormData>({
    date: getBusinessDate(),
    note: '',
  });
  const [cleanupMessage, setCleanupMessage] = useState<string | null>(null);
  const [cleanupRunning, setCleanupRunning] = useState(false);

  const today = getBusinessDate();
  const availableDates = useMemo(
    () => unrecordedMonthEnds(positions, snapshots, today).reverse(),
    [positions, snapshots, today]
  );

  // Calculate current portfolio value
  const currentStats = useMemo(() => {
    let totalValue = 0;
    let totalCash = 0;
    let totalInvestments = 0;

    accounts.forEach((account) => {
      const acctCcy = account.currency || 'CNY';
      const cashCNY = convertToAccountCNY(account.balance, acctCcy, 'CNY', fxRates);
      totalCash += cashCNY;

      const accountPositions = positions.filter((p) => p.accountId === account.id);
      const investValue = accountPositions.reduce((sum, p) => {
        const posCcy = getPositionCurrency(p.symbol, p.assetType, p.currency, acctCcy);
        return sum + convertToAccountCNY(p.currentPrice * p.quantity, posCcy, 'CNY', fxRates);
      }, 0);
      totalInvestments += investValue;
      totalValue += cashCNY + investValue;
    });

    // Calculate change from first snapshot
    const firstSnapshot = snapshots[snapshots.length - 1];
    const totalChange = firstSnapshot ? totalValue - firstSnapshot.totalValue : 0;
    const totalChangePercent = firstSnapshot && firstSnapshot.totalValue > 0
      ? ((totalValue - firstSnapshot.totalValue) / firstSnapshot.totalValue) * 100
      : 0;

    // Calculate daily change (from previous snapshot)
    const prevSnapshot = snapshots.find(s=>s.date<getBusinessDate());
    const dailyChange = prevSnapshot ? totalValue - prevSnapshot.totalValue : 0;
    const dailyChangePercent = prevSnapshot && prevSnapshot.totalValue > 0
      ? ((totalValue - prevSnapshot.totalValue) / prevSnapshot.totalValue) * 100
      : 0;

    // Asset allocation
    const allocationMap = new Map<AssetType, number>();
    ASSET_TYPES.forEach((type) => {
      allocationMap.set(type, 0);
    });

    positions.forEach((position) => {
      const account = accounts.find((a) => a.id === position.accountId);
      if (!account) return;
      const acctCcy = account.currency || 'CNY';
      const posCcy = getPositionCurrency(position.symbol, position.assetType, position.currency, acctCcy);
      const value = convertToAccountCNY(position.currentPrice * position.quantity, posCcy, 'CNY', fxRates);
      allocationMap.set(position.assetType, (allocationMap.get(position.assetType) || 0) + value);
    });

    const allocations = Array.from(allocationMap.entries())
      .filter(([, value]) => value > 0)
      .map(([type, value]) => ({
        type,
        value,
        percentage: totalInvestments > 0 ? (value / totalInvestments) * 100 : 0,
      }));

    // Account values
    const accountValues = accounts.map((account) => {
      const acctCcy = account.currency || 'CNY';
      const accountPositions = positions.filter((p) => p.accountId === account.id);
      const investValue = accountPositions.reduce((sum, p) => {
        const posCcy = getPositionCurrency(p.symbol, p.assetType, p.currency, acctCcy);
        return sum + convertToAccountCNY(p.currentPrice * p.quantity, posCcy, 'CNY', fxRates);
      }, 0);
      const cashCNY = convertToAccountCNY(account.balance, acctCcy, 'CNY', fxRates);
      return {
        accountId: account.id,
        accountName: account.name,
        currency: account.currency,
        value: cashCNY + investValue,
        cash: cashCNY,
        investments: investValue,
      };
    });

    // Position values
    const positionValues: PositionValue[] = positions.map((position) => {
      const account = accounts.find((a) => a.id === position.accountId);
      const acctCcy = account?.currency || 'CNY';
      const posCcy = getPositionCurrency(position.symbol, position.assetType, position.currency, acctCcy);
      const value = convertToAccountCNY(position.currentPrice * position.quantity, posCcy, 'CNY', fxRates);
      const costBasis = convertToAccountCNY(position.avgCost * position.quantity, posCcy, 'CNY', fxRates);
      const pnl = value - costBasis;
      const pnlPercent = costBasis > 0 ? ((value - costBasis) / costBasis) * 100 : 0;
      return {
        positionId: position.id,
        symbol: position.symbol,
        name: position.name,
        assetType: position.assetType,
        quantity: position.quantity,
        avgCost: position.avgCost,
        currentPrice: position.currentPrice,
        value,
        pnl,
        pnlPercent,
      };
    });

    return {
      totalValue,
      totalCash,
      totalInvestments,
      totalChange,
      totalChangePercent,
      dailyChange,
      dailyChangePercent,
      allocations,
      accountValues,
      positionValues,
    };
  }, [accounts, positions, snapshots, fxRates]);

  const adjustedPerformance = useMemo(
    () => computeCashFlowAdjustedPerformance(snapshots, transfers),
    [snapshots, transfers]
  );

  // Chart data
  const chartData = useMemo(() => {
    return [...snapshots].reverse().map((snapshot) => ({
      date: new Date(snapshot.date).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' }),
      value: snapshot.totalValue,
    }));
  }, [snapshots]);

  const [fxInputs,setFxInputs]=useState<Record<string,string>>({});
  const [priceInputs,setPriceInputs]=useState<Record<string,string>>({});
  const [confirmed,setConfirmed]=useState(false);
  function openSnapshot(date = getBusinessDate()) {
    if (!accounts.length) {
      router.push('/accounts?new=1');
      return;
    }
    setConfirmed(false);
    setFxInputs({});
    setPriceInputs({});
    setFormData({ date, note: '' });
    setIsModalOpen(true);
  }
  const day=formData.date;
  const past=!!day && day<getBusinessDate();
  const previous=snapshots.find(s=>s.date===day && s.dataQuality?.complete!==false);
  const currencyOf=(p:typeof positions[number])=>getPositionCurrency(p.symbol,p.assetType,p.currency,accounts.find(a=>a.id===p.accountId)?.currency || 'CNY');
  const held=past ? holdingsIncludingClosed(positions,trades).filter(p=>quantityAtDate(p,trades,day)>0) : positions;
  const codes=Array.from(new Set([...accounts.map(a=>a.currency),...held.map(currencyOf)])).filter(c=>c!=='CNY');
  const locked:Record<string,number>={CNY:1};
  const sources:Record<string,string>={};
  for (const code of codes) {
    const value=fxInputs[day+code];
    const rate=past ? (value?Number(value):previous?.fxToCny?.[code] ?? historyRate(history,code,day)) : rateOf(fxRates,code);
    if (validRate(rate)) {
      locked[code]=rate;
      sources[code]=past ? (value?'手工核对 '+day:previous?.fxSource?.[code] || (previous?.fxToCny?.[code]?'已存快照':'Frankfurter 历史参考汇率')) : fxRates.sources?.[code] || day;
    }
  }
  const missingPrices=past ? [...new Map(held.filter(p=>!historicalPrice(p,day,priceSnapshots)).map(p=>[p.assetType+p.symbol,p])).values()] : [];
  const quotes=[...priceSnapshots,...missingPrices.map(p=>({symbol:p.symbol,assetType:p.assetType,date:day,
    price:Number(priceInputs[day+p.assetType+p.symbol]),currency:currencyOf(p),source:'manual'}))];
  const historical = past ? buildSnapshotAtDate({ date: day, accounts, positions, trades, transfers, fxRates,
    priceSnapshots:quotes, snapshots, cashAdjustments, historicalFx:locked }) : null;
  const exposure:Record<string,number>={};
  for (const a of accounts) exposure[a.currency]=(exposure[a.currency]||0)+a.balance;
  for (const p of positions) {
    const code=currencyOf(p);
    exposure[code]=(exposure[code]||0)+p.currentPrice*p.quantity;
  }
  const issues=historical?.dataQuality.issues ?? codes.filter(code=>exposure[code] && !validRate(locked[code])).map(c=>c+' 暂无有效估值汇率，请稍后刷新');
  const needsReview=past || positions.some(p=> {
    const quote=priceSnapshots.find(q=>q.symbol===p.symbol && q.date===day);
    return p.currentPrice<=0 || (quote ? ['estimate','stale','cached'].includes(quote.dataTier || '') : ledgerDate(p.updatedAt)!==day);
  });
  const canSave=!!day && day<=getBusinessDate() && !issues.length && (!needsReview || confirmed) &&
    Number.isFinite(historical?.totalValue ?? currentStats.totalValue);
  const createSnapshot = () => {
    if (!canSave) return;
    const existing = snapshots.find(item => item.date === formData.date);
    if (existing && !window.confirm('当天已有快照，确认替换这条记录？')) return;
    const values = historical || {
      date: formData.date,
      totalValue: currentStats.totalValue,
      cash: currentStats.totalCash,
      investments: currentStats.totalInvestments,
      totalChange: currentStats.totalChange,
      totalChangePercent: currentStats.totalChangePercent,
      dailyChange: currentStats.dailyChange,
      dailyChangePercent: currentStats.dailyChangePercent,
      allocations: currentStats.allocations,
      accountValues: currentStats.accountValues,
      positionValues: currentStats.positionValues,
      dataQuality: { complete: true, issues: [] },
    };

    const saveSnapshot = existing ? (data: Parameters<typeof addSnapshot>[0]) => useAppStore.getState().updateSnapshot(existing.id, data) : addSnapshot;
    saveSnapshot({
      asOf: past ? undefined : new Date().toISOString(),
      fxToCny:locked, fxSource:sources, exposure:historical?.exposure ?? exposure,
      date: values.date,
      totalValue: values.totalValue,
      cash: values.cash,
      investments: values.investments,
      dailyChange: values.dailyChange,
      dailyChangePercent: values.dailyChangePercent,
      totalChange: values.totalChange,
      totalChangePercent: values.totalChangePercent,
      allocations: values.allocations,
      accountValues: values.accountValues,
      positionValues: values.positionValues,
      dataQuality: values.dataQuality,
      note: [formData.note, values.dataQuality.complete ? '' : `数据不完整：${values.dataQuality.issues.join('；')}`].filter(Boolean).join('｜') || undefined,
    });

    setConfirmed(false); setFxInputs({}); setPriceInputs({});
    setFormData({ date: getBusinessDate(), note: '' });
    setIsModalOpen(false);
    if (searchParams.get('new') === '1') {
      router.replace('/snapshots');
    }
  };

  const runCleanup = async () => {
    setCleanupRunning(true);
    try {
      const result = await cleanupAndRebuildData({
        accounts,
        positions,
        snapshots,
        trades,
        transfers,
        priceSnapshots, cashAdjustments,
        fxRates,
      });
      setCleanupMessage(`检查完成，需核对持仓 ${result.report.dirtyHoldings.length} 条、交易 ${result.report.dirtyTrades.length} 条。按现有资料可估算 ${result.rebuiltSnapshots.length} 个月末的资产。未修改账本。`);
    } finally {
      setCleanupRunning(false);
    }
  };

  const getComparison = (snapshot: Snapshot) => {
    if (!compareSnapshot) return null;
    if (snapshot.id === compareSnapshot.id) return null;

    const older = snapshots.find((s) => s.id === compareSnapshot.id);
    const newer = snapshot;
    if (!older) return null;

    return {
      valueChange: newer.totalValue - older.totalValue,
      valueChangePercent: older.totalValue > 0
        ? ((newer.totalValue - older.totalValue) / older.totalValue) * 100
        : 0,
      cashChange: newer.cash - older.cash,
      investChange: newer.investments - older.investments,
    };
  };

  return (
    <div className="ledger-page">
      <header>
        <div className="max-w-5xl mx-auto px-4 py-5">
          <Link href="/accounts?data=1" className="mb-3 inline-flex items-center gap-1 text-sm text-zinc-500 hover:text-blue-700">
            <span className="rotate-180"><Icon name="right" size={14}/></span>数据管理
          </Link>
          <div className="flex items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">资产快照</h1>
              <p className="mt-1 text-sm text-zinc-500">
                已保存 {snapshots.length} 条记录
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={runCleanup}
                disabled={cleanupRunning}
                className="px-4 py-2 bg-zinc-100 hover:bg-zinc-200 text-zinc-700 rounded-lg text-sm font-medium transition-colors disabled:opacity-60"
              >
                {cleanupRunning ? '检查中…' : '检查数据'}
              </button>
              <button
                onClick={() => openSnapshot()}
                className="flex items-center gap-2 px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-lg text-sm font-medium transition-colors"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                </svg>
                记录快照
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-5xl mx-auto w-full px-4 py-6 space-y-6">
        {cleanupMessage && (
          <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-700">
            {cleanupMessage}
          </div>
        )}
        {accounts.length > 0 && availableDates.length > 0 && (
          <details className="rounded-xl border border-zinc-200 bg-white px-4 py-3 text-sm">
            <summary className="cursor-pointer font-medium text-blue-800">按月补录<span className="ml-2 text-xs font-normal text-zinc-500">可选</span></summary>
            <p className="my-3 text-xs leading-5 text-zinc-600">
              从现有持仓最早的买入日算起，有 {availableDates.length} 个月末未保存资产快照。需要逐月对比时，可选择日期核对后保存。平时无需逐月补齐。
            </p>
            <div className="flex max-h-44 flex-wrap gap-2 overflow-y-auto">
              {availableDates.map(date => <button key={date} className="rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-800 hover:bg-blue-100" onClick={() => openSnapshot(date)}>{date}</button>)}
            </div>
          </details>
        )}
        {/* Current Stats Card */}
        <div className="bg-white border border-zinc-200 rounded-2xl p-6 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-medium text-zinc-900">当前资产概览</h2>
            <span className="text-xs text-zinc-500">
              {new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })}
            </span>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
            <div>
              <p className="text-sm text-zinc-500 mb-1">总资产</p>
              <p className="text-2xl font-bold text-zinc-900">
                {formatDualCurrency(currentStats.totalValue, 'CNY')}
              </p>
            </div>
            <div>
              <p className="text-sm text-zinc-500 mb-1">持仓总值</p>
              <p className="text-2xl font-bold text-zinc-900">
                {formatDualCurrency(currentStats.totalInvestments, 'CNY')}
              </p>
            </div>
            <div>
              <p className="text-sm text-zinc-500 mb-1">现金</p>
              <p className="text-2xl font-bold text-blue-600">
                {formatDualCurrency(currentStats.totalCash, 'CNY')}
              </p>
            </div>
            <div>
              <p className="text-sm text-zinc-500 mb-1">累计变动</p>
              <p className={`text-2xl font-bold ${
                currentStats.totalChange >= 0 ? 'text-red-500' : 'text-green-600'
              }`}>
                {currentStats.totalChange >= 0 ? '+' : '-'}{formatDualCurrency(Math.abs(currentStats.totalChange), 'CNY')}
              </p>
            </div>
          </div>

          {/* Asset Allocation */}
          {currentStats.allocations.length > 0 && (
            <div className="mt-6 pt-6 border-t border-zinc-200">
              <p className="text-sm text-zinc-500 mb-3">资产配置</p>
              <div className="flex flex-wrap gap-3">
                {currentStats.allocations.map((alloc) => {
                  const config = ASSET_TYPE_CONFIG[alloc.type];
                  return (
                    <div
                      key={alloc.type}
                      className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border ${config.color}`}
                    >
                      <Icon name={config.icon} size={15}/>
                      <span className="text-sm font-medium">{config.label}</span>
                      <span className="text-sm">{alloc.percentage.toFixed(1)}%</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <section className="grid gap-3 md:grid-cols-2">
          <div className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm">
            <p className="text-sm font-medium text-zinc-900">资产变化</p>
            <p className="mt-1 text-xs leading-5 text-zinc-500">快照总资产的变化，包含外部入金和取现，因此不等同于投资收益。</p>
          </div>
          <div className="rounded-2xl border border-blue-100 bg-blue-50/70 p-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-zinc-900">现金流调整后表现</p>
                <p className="mt-1 text-xs leading-5 text-zinc-500">净损益除以期初资产与正净入金之和。内部划转抵销。</p>
              </div>
              <p className="text-lg font-semibold text-blue-700 whitespace-nowrap">
                {adjustedPerformance?.cumulativeReturnPercent != null
                  ? formatPercent(adjustedPerformance.cumulativeReturnPercent)
                  : '数据不足'}
              </p>
            </div>
          </div>
        </section>

        {/* Trend Chart */}
        {snapshots.length >= 2 && (
          <div className="bg-white border border-zinc-200 rounded-2xl p-6 shadow-sm">
            <h2 className="text-base font-medium text-zinc-900 mb-4">资产趋势</h2>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
                  <defs>
                    <linearGradient id="colorValue" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="var(--color-blue-500)" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="var(--color-blue-500)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--color-zinc-200)" />
                  <XAxis dataKey="date" stroke="var(--color-zinc-500)" fontSize={12} />
                  <YAxis stroke="var(--color-zinc-500)" fontSize={12} tickFormatter={(v) => `¥${(v / 10000).toFixed(0)}w`} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#ffffff',
                      border: '1px solid var(--color-zinc-200)',
                      borderRadius: '8px',
                      color: 'var(--color-zinc-900)',
                      boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)',
                    }}
                    formatter={(value) => [formatCurrency(value as number), '资产']}
                  />
                  <Area
                    type="monotone"
                    dataKey="value"
                    stroke="var(--color-blue-500)"
                    strokeWidth={2}
                    fill="url(#colorValue)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {/* Snapshots List */}
        {snapshots.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="w-16 h-16 mb-4 rounded-full bg-zinc-100 flex items-center justify-center">
              <svg className="w-8 h-8 text-zinc-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
            </div>
            <h2 className="text-lg font-medium text-zinc-700 mb-1">暂无快照</h2>
            <p className="text-sm text-zinc-500">{accounts.length ? '保存两个不同日期的资产快照后，就能对比资产变化。' : '先添加账户，再保存资产快照。'}</p>
            {accounts.length ? <button className="primary mt-5" onClick={() => openSnapshot()}>记录快照</button> : <Link className="primary mt-5" href="/accounts?new=1">添加账户</Link>}
          </div>
        ) : (
          <div className="space-y-2">
            {/* Compare selector */}
            {snapshots.length >= 2 && (
              <div className="flex items-center gap-3 mb-4">
                <span className="text-sm text-zinc-600">对比快照:</span>
                <select
                  value={compareSnapshot?.id || ''}
                  onChange={(e) => {
                    const snapshot = snapshots.find((s) => s.id === e.target.value);
                    setCompareSnapshot(snapshot || null);
                  }}
                  className="px-3 py-1.5 bg-white border border-zinc-300 rounded-lg text-sm text-zinc-700 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
                >
                  <option value="">选择快照对比</option>
                  {snapshots.map((s) => (
                    <option key={s.id} value={s.id}>
                      {new Date(s.date).toLocaleDateString('zh-CN')} - {formatCurrency(s.totalValue)}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {snapshots.map((record,index) => {
              const prev=snapshots[index+1];
              const snapshot={...record,dailyChange:prev?record.totalValue-prev.totalValue:0,dailyChangePercent:prev?.totalValue?(record.totalValue/prev.totalValue-1)*100:0};
              const comparison = getComparison(snapshot);
              const dailyColor = snapshot.dailyChange >= 0 ? 'text-red-500' : 'text-green-600';

              return (
                <div
                  key={snapshot.id}
                  className={`bg-white border rounded-xl p-4 transition-colors cursor-pointer ${
                    selectedSnapshot?.id === snapshot.id
                      ? 'border-blue-500 shadow-sm'
                      : 'border-zinc-200 hover:border-zinc-300'
                  }`}
                  onClick={() => setSelectedSnapshot(selectedSnapshot?.id === snapshot.id ? null : snapshot)}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-3 mb-1.5">
                        <span className="text-base font-medium text-zinc-900">
                          {new Date(snapshot.date).toLocaleDateString('zh-CN', {
                            year: 'numeric',
                            month: 'long',
                            day: 'numeric',
                          })}
                        </span>
                        {snapshot.note && (
                          <span className="text-xs text-zinc-500 bg-zinc-100 px-2 py-0.5 rounded">
                            {snapshot.note}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-zinc-500">
                        <span>持仓: {formatDualCurrency(snapshot.investments, 'CNY')}</span>
                        <span>现金: {formatDualCurrency(snapshot.cash, 'CNY')}</span>
                      </div>
                    </div>
                    <div className="text-right ml-4 space-y-1">
                      <p className="text-lg font-semibold text-zinc-900">
                        {formatDualCurrency(snapshot.totalValue, 'CNY')}
                      </p>
                      <div className={`flex items-center justify-end gap-2 text-sm ${dailyColor}`}>
                        <span className="text-xs">较上次</span><span>{snapshot.dailyChange >= 0 ? '+' : ''}{formatCurrency(snapshot.dailyChange)}</span>
                        <span className="text-xs">({formatPercent(snapshot.dailyChangePercent)})</span>
                      </div>
                    </div>
                  </div>

                  {/* Expanded details */}
                  {selectedSnapshot?.id === snapshot.id && (
                    <div className="mt-4 pt-4 border-t border-zinc-200 space-y-4">
                      {Object.entries(snapshot.fxToCny ?? {}).filter(([code])=>code!=='CNY').map(([code,r])=><p key={code} className="text-xs text-zinc-500">{code} × {r.toFixed(6)} · {snapshot.fxSource?.[code]}</p>)}
                      {/* Comparison */}
                      {comparison && (
                        <div className="p-3 bg-zinc-50 rounded-lg">
                          <p className="text-xs text-zinc-500 mb-2">
                            相比 {new Date(compareSnapshot!.date).toLocaleDateString('zh-CN')}
                          </p>
                          <div className="grid grid-cols-3 gap-4 text-sm">
                            <div>
                              <span className="text-zinc-500">资产变化</span>
                              <p className={`font-medium ${comparison.valueChange >= 0 ? 'text-red-500' : 'text-green-600'}`}>
                                {comparison.valueChange >= 0 ? '+' : ''}{formatDualCurrency(comparison.valueChange, 'CNY')}
                                <span className="text-xs ml-1">({formatPercent(comparison.valueChangePercent)})</span>
                              </p>
                            </div>
                            <div>
                              <span className="text-zinc-500">持仓变化</span>
                              <p className={`font-medium ${comparison.investChange >= 0 ? 'text-red-500' : 'text-green-600'}`}>
                                {comparison.investChange >= 0 ? '+' : ''}{formatDualCurrency(comparison.investChange, 'CNY')}
                              </p>
                            </div>
                            <div>
                              <span className="text-zinc-500">现金变化</span>
                              <p className={`font-medium ${comparison.cashChange >= 0 ? 'text-red-500' : 'text-green-600'}`}>
                                {comparison.cashChange >= 0 ? '+' : ''}{formatDualCurrency(comparison.cashChange, 'CNY')}
                              </p>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Asset allocation */}
                      <div>
                        <p className="text-sm text-zinc-600 mb-2">资产配置</p>
                        <div className="flex flex-wrap gap-2">
                          {snapshot.allocations.map((alloc) => {
                            const config = ASSET_TYPE_CONFIG[alloc.type];
                            return (
                              <div
                                key={alloc.type}
                                className={`flex items-center gap-1.5 px-2 py-1 rounded border ${config.color}`}
                              >
                                <Icon name={config.icon} size={15}/>
                                <span className="text-xs">{config.label}</span>
                                <span className="text-xs font-medium">{alloc.percentage.toFixed(1)}%</span>
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {/* Account breakdown */}
                      <div>
                        <p className="text-sm text-zinc-600 mb-2">账户明细</p>
                        <div className="space-y-2">
                          {snapshot.accountValues.map((av) => (
                            <div key={av.accountId} className="flex items-center justify-between text-sm">
                              <span className="text-zinc-700">{av.accountName}</span>
                              <div className="flex items-center gap-4 text-zinc-500">
                                <span>持仓 {formatCurrency(av.investments)}</span>
                                <span>现金 {formatCurrency(av.cash)}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Position details */}
                      {snapshot.positionValues.length > 0 && (
                        <div>
                          <p className="text-sm text-zinc-600 mb-2">持仓明细</p>
                          <div className="space-y-1.5">
                            {snapshot.positionValues.map((pv) => {
                              const config = ASSET_TYPE_CONFIG[pv.assetType];
                              return (
                                <div key={pv.positionId} className="flex items-center justify-between text-sm py-1.5 border-b border-zinc-100 last:border-0">
                                  <div className="flex items-center gap-2">
                                    <span className={`text-xs px-1.5 py-0.5 rounded border ${config.color}`}>
                                      {pv.symbol}
                                    </span>
                                    <span className="text-zinc-700">{pv.name}</span>
                                  </div>
                                  <div className="flex items-center gap-4 text-zinc-500">
                                    <span>{pv.quantity}</span>
                                    <span className={pv.pnl >= 0 ? 'text-red-500' : 'text-green-600'}>
                                      {pv.pnl >= 0 ? '+' : ''}{formatDualCurrency(pv.pnl, 'CNY')}
                                    </span>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* Delete button */}
                      <div className="pt-2">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            if (confirm('确定要删除这个快照吗？')) {
                              deleteSnapshot(snapshot.id);
                              if (selectedSnapshot?.id === snapshot.id) {
                                setSelectedSnapshot(null);
                              }
                            }
                          }}
                          className="text-sm text-red-400 hover:text-red-300 transition-colors"
                        >
                          删除快照
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* Create Snapshot Modal */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          onClick={() => setIsModalOpen(false)}
        >
          <div
            className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-white border border-zinc-200 rounded-2xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-200">
              <h2 className="text-lg font-semibold text-zinc-900">记录快照</h2>
              <button
                onClick={() => setIsModalOpen(false)}
                className="w-8 h-8 flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 transition-colors"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div>
                <label className="block text-sm font-medium text-zinc-700 mb-1.5">
                  快照日期
                </label>
                <input
                  type="date" max={getBusinessDate()}
                  value={formData.date}
                  onChange={(e) => {setConfirmed(false);setFormData({ ...formData, date: e.target.value })}}
                  className="w-full px-3.5 py-2.5 bg-zinc-100/50 border border-zinc-300 rounded-lg text-zinc-900 focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500/50 transition-colors"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-zinc-700 mb-1.5">
                  备注 (可选)
                </label>
                <input
                  type="text"
                  value={formData.note}
                  onChange={(e) => setFormData({ ...formData, note: e.target.value })}
                  placeholder="例如：月底总结、年中盘点"
                  className="w-full px-3.5 py-2.5 bg-zinc-100/50 border border-zinc-300 rounded-lg text-zinc-900 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500/50 transition-colors"
                />
              </div>

              {codes.map(code=><label key={code} className="block text-sm">1 {code} 折合人民币
                {past ? <input type="number" step="any" min="0" placeholder={locked[code]?.toString() || '填写该日汇率'} className="mt-1 w-full rounded-lg border p-2"
                  value={fxInputs[day+code] ?? ''} onChange={e=>{setConfirmed(false);setFxInputs({...fxInputs,[day+code]:e.target.value})}}/>
                  : <span className="ml-2 text-blue-700">{locked[code]?.toFixed(6) || '—'} {sources[code]}</span>}
              </label>)}
              {missingPrices.map(p=><label className="block text-sm" key={p.assetType+p.symbol}>{p.name} · {day} 收盘价（{currencyOf(p)}）
                <input type="number" min="0" step="any" className="mt-1 w-full rounded-lg border p-2" value={priceInputs[day+p.assetType+p.symbol] ?? ''}
                  onChange={e=>{setConfirmed(false);setPriceInputs({...priceInputs,[day+p.assetType+p.symbol]:e.target.value})}}/>
              </label>)}
              {issues.length>0 && <p role="alert" className="text-sm text-amber-700">{issues.join('、')}</p>}
              {needsReview && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>我已核对估值日的余额、持仓和价格</label>}
              {/* Preview */}
              <div className="p-4 bg-zinc-50 border border-zinc-200 rounded-lg space-y-2">
                <p className="text-sm text-zinc-500">快照预览</p>
                {historical && <p className="text-xs text-amber-700">历史回补按当日估值，缺项需补齐后保存。</p>}
                <div className="flex items-center justify-between">
                  <span className="text-zinc-500">总资产</span>
                  <span className="text-lg font-semibold text-zinc-900">
                    {formatDualCurrency(historical?.totalValue ?? currentStats.totalValue, 'CNY')}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-zinc-500">持仓 + 现金</span>
                  <span className="text-zinc-700">
                    {formatDualCurrency(historical?.investments ?? currentStats.totalInvestments, 'CNY')} + {formatDualCurrency(historical?.cash ?? currentStats.totalCash, 'CNY')}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex gap-3 px-5 py-4 border-t border-zinc-200">
              <button
                onClick={() => setIsModalOpen(false)}
                className="flex-1 px-4 py-2.5 border border-zinc-300 rounded-lg text-zinc-700 hover:bg-zinc-50 transition-colors"
              >
                取消
              </button>
              <button
                onClick={createSnapshot} disabled={!canSave}
                className="flex-1 px-4 py-2.5 disabled:opacity-40 bg-blue-500 hover:bg-blue-600 text-white rounded-lg font-medium transition-colors"
              >
                保存快照
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
