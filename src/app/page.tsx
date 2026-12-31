'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import AnnualBreakdown from '@/components/AnnualBreakdown';
import AssetTrend from '@/components/AssetTrend';
import { usePrivacy } from '@/components/Privacy';
import Icon from '@/components/Icon';
import PortfolioAssistant from '@/components/PortfolioAssistant';
import { useResearchPortfolio } from '@/lib/hooks/useResearchPortfolio';
import { useAuth } from '@/components/AuthProvider';
import { HKQuoteStatus } from '@/components/HKQuoteStatus';
import RefreshSummary from '@/components/RefreshSummary';
import { refreshHoldings, type RefreshReport } from '@/lib/refreshHoldings';
import { useAppStore } from '@/lib/store';
import { returnObservations } from '@/lib/returnTrend';
import { HistoryStatus, useHistoryStatus } from '@/components/MarketHistory';
import { useBenchmarkComparison } from '@/lib/hooks/useBenchmarkComparison';
import { convertToAccountCNY, getPositionCurrency, rateOf, validRate } from '@/lib/fx';
import { historicRate } from '@/lib/returnEngine';
import { ledgerDate } from '@/lib/businessDate';
import { getPnLColor } from '@/config/colors';
import { formatCurrency, formatPercent } from '@/utils/format';
import { computeAdvancedPerformance, computeCashFlowAdjustedPerformance, openingFxEffect } from '@/lib/performance';
import {
  ALLOCATION_CATEGORIES,
  calculateAllocationDeviations,
  calculateRebalanceRecommendations,
  validateAllocationRows,
  type AllocationCategory,
} from '@/lib/targetAllocation';

export default function HomePage() {
  const {
    accounts,
    positions,
    snapshots,
    cashAdjustments,
    targetAllocations,
    addTargetAllocation,
    updateTargetAllocation,
  } = useAppStore();
  const [isAllocationEditorOpen, setIsAllocationEditorOpen] = useState(false);
  const [allocationName, setAllocationName] = useState('我的目标配置');
  const [allocationRows, setAllocationRows] = useState<Record<AllocationCategory, string>>({
    stock: '',
    fund: '',
    bank_wealth_management: '',
    bank_cash: '',
    cash: '',
  });
  const [allocationError, setAllocationError] = useState<string | null>(null);
  const {masked,setMasked}=usePrivacy();
  const {brief,assetAllocations,pnlStats,yearLines,fxRates,fxLoading,transfers,rates,valuation}=useResearchPortfolio(masked);
  const {today,loading:historyLoading}=useHistoryStatus();
  const returnsLoading=historyLoading || (fxLoading && rates.asOf !== today &&
    (accounts.some(a=>a.currency !== 'CNY') || positions.some(p=>getPositionCurrency(p.symbol,p.assetType,p.currency,'CNY') !== 'CNY')));
  const returns=useMemo(() => masked || returnsLoading ? [] :
    returnObservations(positions,accounts,rates,valuation,today),
    [masked,returnsLoading,positions,accounts,rates,valuation,today]);
  const benchmark = useBenchmarkComparison(snapshots, transfers);

  const [refreshing, setRefreshing] = useState(false);
  const [status, setStatus] = useState<RefreshReport | string | null>(null);
  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    setStatus(null);
    try {
      setStatus(await refreshHoldings(positions));
    } catch {
      setStatus('市值更新中断，请重试');
    } finally {
      setRefreshing(false);
    }
  }

  const totalStats = useMemo(() => {
    const currencies = new Set<string>();
    let knownInvest = 0;
    let knownCount = 0;
    let totalInvestCNY = 0;
    let totalCashCNY = 0;
    let totalCostBasis = 0;

    accounts.forEach((account) => {
      const acctCcy = account.currency || 'CNY';
      if (acctCcy !== 'CNY' && account.balance) currencies.add(acctCcy);
      totalCashCNY += convertToAccountCNY(account.balance, acctCcy, 'CNY', fxRates);
    });

    positions.forEach((p) => {
      const account = accounts.find((a) => a.id === p.accountId);
      const acctCcy = account?.currency || 'CNY';
      const posCcy = getPositionCurrency(p.symbol, p.assetType, p.currency, acctCcy);
      const positionValueCNY = convertToAccountCNY(p.currentPrice * p.quantity, posCcy, 'CNY', fxRates);
      const positionCostCNY = convertToAccountCNY(p.avgCost * p.quantity, posCcy, 'CNY', fxRates);
      if (posCcy !== 'CNY') currencies.add(posCcy);
      if (Number.isFinite(positionValueCNY)) {
        knownInvest += positionValueCNY;
        knownCount++;
      }
      totalInvestCNY += positionValueCNY;
      totalCostBasis += positionCostCNY;
    });

    return {
      currencies: [...currencies], knownInvest, knownCount,
      totalAssetsCNY: totalInvestCNY + totalCashCNY,
      totalInvestCNY,
      totalCashCNY,
      assetPnL: totalInvestCNY - totalCostBasis,
      pnlPercent: totalCostBasis > 0 ? ((totalInvestCNY - totalCostBasis) / totalCostBasis) * 100 : 0,
    };
  }, [accounts, positions, fxRates]);

  const adjustedPerformance = useMemo(() => computeCashFlowAdjustedPerformance(snapshots, transfers), [snapshots, transfers]);
  const advancedPerformance = useMemo(() => computeAdvancedPerformance(snapshots, transfers), [snapshots, transfers]);
  const fxEffect = openingFxEffect(snapshots);
  const incomeAttribution = useMemo(() => cashAdjustments.reduce((totals, item) => {
    totals[item.category] += item.amount * historicRate(item.currency,ledgerDate(item.occurredAt),snapshots,item.fxToCny);
    return totals;
  }, { dividend: 0, interest: 0, tax: 0, fee: 0 }), [cashAdjustments, snapshots]);
  const activeTargetAllocation = targetAllocations[0];
  const allocationDeviations = useMemo(() => {
    if (!activeTargetAllocation) return [];
    const current = assetAllocations.reduce<Partial<Record<AllocationCategory, number>>>((result, item) => {
      result[item.type] = (result[item.type] ?? 0) + item.percentage;
      return result;
    }, {});
    return calculateAllocationDeviations(current, activeTargetAllocation).slice(0, 3);
  }, [activeTargetAllocation, assetAllocations]);
  const rebalanceRecommendations = useMemo(() => {
    if (!activeTargetAllocation) return [];
    const current = assetAllocations.reduce<Partial<Record<AllocationCategory, number>>>((result, item) => {
      result[item.type] = (result[item.type] ?? 0) + item.percentage;
      return result;
    }, {});
    return calculateRebalanceRecommendations(current, activeTargetAllocation, totalStats.totalAssetsCNY)
      .filter((item) => item.action !== '保持')
      .slice(0, 3);
  }, [activeTargetAllocation, assetAllocations, totalStats.totalAssetsCNY]);



  const openAllocationEditor = () => {
    setAllocationName(activeTargetAllocation?.name || '我的目标配置');
    setAllocationRows(ALLOCATION_CATEGORIES.reduce<Record<AllocationCategory, string>>((rows, { category }) => {
      const target = activeTargetAllocation?.allocations.find((item) => item.category === category)?.percentage;
      rows[category] = target === undefined ? '' : String(target);
      return rows;
    }, { stock: '', fund: '', bank_wealth_management: '', bank_cash: '', cash: '' }));
    setAllocationError(null);
    setIsAllocationEditorOpen(true);
  };
  const saveAllocation = () => {
    const rows = ALLOCATION_CATEGORIES.flatMap(({ category }) => {
      const raw = allocationRows[category].trim();
      return raw === '' ? [] : [{ category, percentage: Number(raw) }];
    });
    const error = !rows.length ? '请填写至少一项目标比例。' : !allocationName.trim() ? '请输入目标配置名称。' : validateAllocationRows(rows);
    if (error) {
      setAllocationError(error);
      return;
    }
    if (activeTargetAllocation) updateTargetAllocation(activeTargetAllocation.id, { name: allocationName.trim(), allocations: rows });
    else addTargetAllocation({ name: allocationName.trim(), allocations: rows });
    setIsAllocationEditorOpen(false);
  };

  const { localOnly } = useAuth();
  const money = (amount: number) => masked ? '••••' : formatCurrency(amount);
  const dateLabel = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' }).format(new Date());
  const colors = ['#339cf4', '#8ccffb', '#ffb963', '#a1a8b5'];
  const [whole, cents] = money(totalStats.totalAssetsCNY).split('.');
  const month = pnlStats.monthly;
  let offset = 0;
  const segments = assetAllocations.map((item, index) => {
    const start = offset;
    offset += item.percentage;
    return colors[index] + ' ' + start + '% ' + offset + '%';
  });
  const shortcuts = [
    { href: accounts.length ? '/positions?new=1' : '/positions', label: '添加持仓', icon: 'chart', hint: '录入已有资产' },
    { href: accounts.length ? '/trades?new=1' : '/trades', label: '记录交易', icon: 'trade', hint: '买入或卖出' },
    { href: '/positions?import=1', label: 'AI 导入持仓', icon: 'spark', hint: '识别截图或表格' },
  ] as const;

  return (
    <div className="dashboard">
      <main className="shell pb-8">
        <header className="dashboard-heading">
          <div className="flex items-center gap-4">
            <h1>资产总览</h1>
            <span className="today">{dateLabel}</span>
          </div>
          <div className="flex gap-2">
            <Link href="/accounts?data=1" className="secondary" aria-label="数据管理" title="数据管理">
              <Icon name="storage" size={16}/><span className="hidden sm:inline">数据管理</span>
            </Link>
            {accounts.length > 0 && <button className="primary" onClick={refresh} disabled={refreshing}>
              <span className={refreshing ? 'animate-spin' : ''}><Icon name="refresh" size={16}/></span>
              {refreshing ? '刷新中…' : '刷新市值'}
            </button>}
          </div>
        </header>

        {!masked && <RefreshSummary report={status}/>}
        <div className="overview">
          <section className="panel wealth">
            <div>
              <div className="balance-label">
                总资产（CNY）
                <button aria-label={masked ? '显示全站金额' : '隐藏全站金额'} title={masked ? '显示全站金额' : '隐藏全站金额'} className="p-1" onClick={() => setMasked(!masked)}><Icon name={masked ? 'hidden' : 'eye'} /></button>
              </div>
              <strong className={whole.length > 10 ? 'long-amount' : ''}>{whole}{cents && <span>.{cents}</span>}</strong>
              {!masked && <HKQuoteStatus positions={positions}/>}
              {!masked && accounts.length > 0 && <a href="#performance" className="monthly">
                本月净收益
                <b className={getPnLColor(month.change)}>{formatCurrency(month.change,'CNY',{showSign:true})}</b>
                {Number.isFinite(month.changePercent) && <span className={getPnLColor(month.change)}>{formatPercent(month.changePercent)}</span>}
                {month.excluded && <span>已跳过 {month.excluded.length} 项</span>}
                <Icon name="right" size={14}/>
              </a>}
            </div>
            {!masked && accounts.length > 0 && <AssetTrend records={snapshots} current={totalStats.totalAssetsCNY} returns={returns} loading={returnsLoading}/>}
            <dl className={[totalStats.totalCashCNY,totalStats.totalInvestCNY,totalStats.knownInvest,totalStats.assetPnL]
              .some(value => money(value).length > 11) ? 'wide-values' : undefined}>
              <div><dt>可用现金</dt><dd>{money(totalStats.totalCashCNY)}</dd></div>
              <div>{!Number.isFinite(totalStats.totalInvestCNY) && totalStats.knownCount > 0
                ? <><dt>已折算持仓小计</dt><dd>{money(totalStats.knownInvest)}</dd></>
                : <><dt>持仓市值</dt><dd>{money(totalStats.totalInvestCNY)}</dd></>}</div>
              <div><dt>持仓价差</dt><dd className={masked ? undefined : getPnLColor(totalStats.assetPnL)}>{!masked && totalStats.assetPnL > 0 && '+'}{money(totalStats.assetPnL)}</dd></div>
            </dl>
          </section>
          <section className="panel distribution">
            <div className="flex items-center justify-between">
              <h2>资产分布</h2>
              <button onClick={openAllocationEditor} className="flex items-center gap-1.5 text-sm text-blue-600"><Icon name="target" size={16}/>{activeTargetAllocation ? '编辑目标' : '设置目标'}</button>
            </div>
            <div className="allocation-body">
              <div className="allocation-chart" style={{background: offset > 0 ? 'conic-gradient(' + segments.join(',') + ')' : 'var(--color-zinc-100)'}}>
                <div><b className="text-xl font-semibold text-zinc-900">{positions.length}</b>笔持仓</div>
              </div>
              <div className="legend">
                {assetAllocations.map((item, index) => (
                  <div key={item.type} className="flex items-center gap-2 text-sm text-zinc-600" title={money(item.value)}>
                    <span className="size-2.5 rounded-full" style={{background:colors[index]}}/>{item.name}
                    <span className="ml-auto font-medium text-zinc-900">{offset ? item.percentage.toFixed(1) + '%' : '—'}</span>
                  </div>
                ))}
              </div>
            </div>
          </section>
          <section className="panel flex flex-col max-md:row-start-2">
            <div className="flex items-center justify-between">
              <h2>我的账户 <span className="ml-1 text-sm font-normal text-zinc-500">{accounts.length}</span></h2>
              {accounts.length > 0 && <Link href="/accounts?new=1" className="flex items-center gap-1 text-sm text-blue-600"><Icon name="plus" size={16}/>添加账户</Link>}
            </div>
            {accounts.length ? <div className="mt-3">
              {accounts.slice(0,4).map(account => {
                const value = positions.filter(p => p.accountId === account.id).reduce((sum, p) =>
                  sum + convertToAccountCNY(p.currentPrice * p.quantity, getPositionCurrency(p.symbol, p.assetType, p.currency, account.currency), 'CNY', fxRates),
                  convertToAccountCNY(account.balance, account.currency, 'CNY', fxRates));
                return <Link key={account.id} className="action-row" href={'/positions?account=' + encodeURIComponent(account.id)}>
                  <span data-kind={account.type}><Icon name={account.type === 'bank' ? 'bank' : account.type === 'securities' ? 'chart' : account.type === 'fund' ? 'fund' : 'wallet'}/></span>
                  <div className="min-w-0 flex-1"><p className="truncate">{account.name}</p><p className="text-xs font-normal text-zinc-500">{account.currency}</p></div>
                  <span className="account-value">{money(value)}</span><Icon name="right" size={15}/>
                </Link>;
              })}
              <Link className="mt-3 block text-sm text-blue-600" href="/accounts">管理全部账户 →</Link>
            </div> : <div className="flex flex-1 flex-col items-center justify-center gap-2 pb-2 pt-5 text-center">
              <svg aria-hidden="true" viewBox="0 0 120 76" width="102" height="65" fill="none">
                <ellipse cx="60" cy="68" rx="46" ry="5" fill="#eef7fd"/>
                <path fill="#bce6ff" d="m25 28 46-22q5-2 7 3l7 21z"/>
                <rect x="31" y="15" width="58" height="39" rx="5" fill="#69bdfa" transform="rotate(-8 60 35)"/>
                <rect x="23" y="23" width="70" height="43" rx="8" fill="#e6f6ff" stroke="#2498e5" strokeWidth="1.7"/>
                <rect x="68" y="36" width="29" height="17" rx="5" fill="#fff" stroke="#2498e5" strokeWidth="1.7"/>
                <circle cx="77" cy="44.5" r="2.5" fill="#2498e5"/>
                <path d="M103 12v10m-5-5h10M11 40v7m-3.5-3.5h7" stroke="#88ccf8" strokeWidth="2" strokeLinecap="round"/>
              </svg>
              <h3 className="font-semibold">添加第一个账户</h3>
              <p className="text-sm text-zinc-500">先填写账户和可用余额，再录入已有持仓或交易。</p>
              <div className="mt-3 flex gap-3">
                <Link className="primary" href="/accounts?new=1"><Icon name="plus"/>添加账户</Link>
                <Link className="secondary" href="/accounts?data=1">导入备份</Link>
              </div>
            </div>}
          </section>
          <section className="panel">
            <h2>快捷操作</h2>
            <div className="mt-3">
              {shortcuts.map(item => <Link key={item.href} href={item.href} className="action-row">
                <span data-kind={item.icon}><Icon name={item.icon}/></span>{item.label}
                <span className="text-xs font-normal text-zinc-500">{item.hint}</span><Icon name="right" size={16}/>
              </Link>)}
            </div>
          </section>
        </div>
        {totalStats.currencies.length > 0 && <div className="my-4 text-xs leading-5 text-zinc-500">
          {totalStats.currencies.map(code => {
            const rate = rateOf(fxRates, code);
            return <p key={code}>{validRate(rate)
              ? <>1 {code === 'HKD' ? '港元' : code} ≈ {rate.toFixed(6)} 元 · {fxRates.sources?.[code]}</>
              : fxLoading ? '正在获取 ' + code + ' 汇率…' : code + ' 汇率暂缺，相关金额未折算。请点击「刷新市值」重试。'}</p>;
          })}
        </div>}
        {localOnly && <p className="my-5 flex items-center gap-2 text-xs leading-5 text-zinc-500"><Icon name="shield" size={16}/>账本保存在当前浏览器。清除数据前请导出 JSON 备份。</p>}
        {brief && <PortfolioAssistant brief={brief}/>}
        {!masked && <div className="mt-5 grid min-w-0 grid-cols-1 gap-5">
        {cashAdjustments.length > 0 && (
          <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
            <h2 className="text-base font-medium text-zinc-900">收益归因</h2>
            <p className="mt-1 text-xs text-zinc-500">仅统计已记录的股息、利息、税费和其他费用。</p>
            <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-4">
              <div><p className="text-xs text-zinc-500">股息</p><p className="mt-1 font-semibold text-red-500">+{formatCurrency(incomeAttribution.dividend)}</p></div>
              <div><p className="text-xs text-zinc-500">利息</p><p className="mt-1 font-semibold text-red-500">+{formatCurrency(incomeAttribution.interest)}</p></div>
              <div><p className="text-xs text-zinc-500">税费</p><p className="mt-1 font-semibold text-zinc-800">-{formatCurrency(incomeAttribution.tax)}</p></div>
              <div><p className="text-xs text-zinc-500">其他费用</p><p className="mt-1 font-semibold text-zinc-800">-{formatCurrency(incomeAttribution.fee)}</p></div>
            </div>
          </section>
        )}

        {accounts.length>0 && <>
        <section id="performance" className="panel scroll-mt-20">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-semibold text-zinc-900">投资表现</h2>
            {snapshots.length >= 2 && <span className="text-xs text-zinc-500">{snapshots.at(-1)?.date} 至 {snapshots[0].date}</span>}
          </div>
          {snapshots.length>=2 && <>
          <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-5 md:grid-cols-4">
            {[
              ['累计净收益',adjustedPerformance ? formatCurrency(adjustedPerformance.cumulativeReturn) : '—'],
              [advancedPerformance.estimated?'时间加权 TWR（估算）':'时间加权 TWR',formatPercent(advancedPerformance.twrPercent ?? NaN)],
              ['资金加权 XIRR（年化）',formatPercent(advancedPerformance.xirrPercent ?? NaN)],
              ['期初外币汇兑影响',formatCurrency(fxEffect ?? NaN)],
            ].map(([label,value])=><div key={label}><p className="text-xs text-zinc-500">{label}</p>
              <p className="mt-1 break-all text-lg font-semibold tabular-nums text-zinc-900">{value}</p></div>)}
          </div>
          <p className="mt-4 text-xs leading-5 text-zinc-500">按所示区间的人民币快照计算，已扣除净入金。{snapshots.some(s=>!s.fxToCny && s.accountValues?.some(a=>a.currency!=='CNY')) && '含未锁定汇率的旧快照，请在「数据管理」的「资产快照」中核对历史估值。'}汇兑影响只计算期初外币资产，已包含在净收益中。{advancedPerformance.estimated && '期间缺少入金或出金当日估值，采用按天加权的修正迪茨法估算。'}</p>
          {!advancedPerformance.complete && <p className="mt-2 text-xs text-amber-700">{advancedPerformance.issues.join('。')}</p>}
          </>}
          <div className="mt-4 grid grid-cols-3 gap-2 border-t border-zinc-100 pt-4">
            {([['今日',pnlStats.daily],['本月',pnlStats.monthly],['今年',pnlStats.yearly]] as const).map(([label,stat])=>
              <div key={label}><p className="text-xs text-zinc-500">{label}净收益</p>
                <p className={'mt-1 break-all font-semibold '+getPnLColor(stat.change)}>{formatCurrency(stat.change)}</p>
                {Number.isFinite(stat.changePercent) && <p className="text-xs text-zinc-500">{formatPercent(stat.changePercent)}</p>}
                {stat.excluded && <details className="mt-1 text-xs leading-5 text-zinc-500">
                  <summary className="cursor-pointer text-blue-700">已跳过 {stat.excluded.length} 项</summary>
                  <p className="break-words">{stat.excluded.join('、')}</p>
                </details>}
              </div>)}
          </div>
          <p className="mt-3 text-xs leading-5 text-zinc-500">仅统计当期数据齐全的资产，缺少价格、汇率或期初记录的项目补齐后自动计入。收益率以计入部分的期初资产加正净入金为分母。</p>
          {!returnsLoading && <AnnualBreakdown today={today} lines={yearLines} total={pnlStats.yearly}/>}
          <HistoryStatus/>
        </section>
        {snapshots.length>=2 && <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-medium text-zinc-900">沪深300基准</h2>
          {benchmark.comparison ? (() => {
            const last = benchmark.comparison.points.at(-1)!;
            const excess = last.portfolio - last.benchmark;
            return <div className="mt-4 grid gap-4 md:grid-cols-3"><div><p className="text-xs text-zinc-500">组合区间回报</p><p className="mt-1 text-lg font-semibold">{formatPercent(last.portfolio)}</p></div><div><p className="text-xs text-zinc-500">沪深300</p><p className="mt-1 text-lg font-semibold">{formatPercent(last.benchmark)}</p></div><div><p className="text-xs text-zinc-500">变动差额</p><p className={`mt-1 text-lg font-semibold ${getPnLColor(excess)}`}>{formatPercent(excess)}</p></div></div>;
          })() : <p className="mt-3 text-sm text-zinc-500">{benchmark.loading ? '正在加载真实基准行情…' : benchmark.error || '暂无可对比的基准行情。'}</p>}
          <p className="mt-3 text-xs text-zinc-400">按首个共同日期比较，组合回报剔除外部出入金。行情来自东方财富。</p>
        </section>}

        </>}
        {activeTargetAllocation && allocationDeviations.length > 0 && (
          <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-medium text-zinc-900">策略偏离</h2>
                <p className="text-xs text-zinc-500">只看偏离最大的三项。</p>
              </div>
              <button onClick={openAllocationEditor} className="text-sm text-blue-600 hover:text-blue-700">编辑目标</button>
            </div>
            <div className="mt-4 grid gap-3 md:grid-cols-3">
              {allocationDeviations.map((item) => (
                <div key={item.category} className="rounded-2xl border border-zinc-200 bg-zinc-50 p-4">
                  <p className="text-sm font-medium text-zinc-900">{item.label}</p>
                  <p className="mt-2 text-sm text-zinc-600">当前 {item.currentPercentage.toFixed(1)}% · 目标 {item.targetPercentage.toFixed(1)}%</p>
                  <p className="mt-1 text-sm font-semibold text-zinc-900">偏离 {item.deviation > 0 ? '+' : ''}{item.deviation.toFixed(1)}%</p>
                </div>
              ))}
            </div>
          </section>
        )}

        {totalStats.totalAssetsCNY > 0 && rebalanceRecommendations.length > 0 && (
          <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
            <h2 className="text-base font-medium text-zinc-900">再平衡建议</h2>
            <p className="mt-1 text-xs text-zinc-500">按当前总资产估算，仅作为组合调整参考。</p>
            <div className="mt-4 grid gap-3 md:grid-cols-3">
              {rebalanceRecommendations.map((item) => (
                <div key={item.category} className="rounded-2xl border border-zinc-200 bg-zinc-50 p-4">
                  <p className="text-sm font-medium text-zinc-900">{item.label}</p>
                  <p className="mt-2 text-lg font-semibold text-zinc-900">{item.action} {formatCurrency(item.amount)}</p>
                  <p className="mt-1 text-xs text-zinc-500">当前 {item.currentPercentage.toFixed(1)}% → 目标 {item.targetPercentage.toFixed(1)}%</p>
                </div>
              ))}
            </div>
          </section>
        )}

        </div>}
      </main>
      {isAllocationEditorOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4" role="dialog" aria-modal="true" aria-label="编辑目标配置">
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-xl">
            <h2 className="text-lg font-semibold text-zinc-900">目标资产配置</h2>
            <input value={allocationName} onChange={(event) => setAllocationName(event.target.value)} className="mt-4 w-full rounded-xl border border-zinc-300 px-3 py-2" placeholder="配置名称" />
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {ALLOCATION_CATEGORIES.map(({ category, label }) => (
                <label key={category} className="text-sm text-zinc-600">
                  {label}（%）
                  <input type="number" min="0" max="100" step="0.1" value={allocationRows[category]} onChange={(event) => setAllocationRows((rows) => ({ ...rows, [category]: event.target.value }))} className="mt-1 w-full rounded-xl border border-zinc-300 px-3 py-2" />
                </label>
              ))}
            </div>
            {allocationError && <p className="mt-3 text-sm text-red-600">{allocationError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button onClick={() => setIsAllocationEditorOpen(false)} className="rounded-xl px-4 py-2 text-sm text-zinc-600">取消</button>
              <button onClick={saveAllocation} className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white">保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
