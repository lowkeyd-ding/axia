'use client';

import { formatBusinessDateTime } from '@/lib/businessDate';

import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAppStore } from '@/lib/store';
import { getPositionCurrency, rateOf, validRate } from '@/lib/fx';
import { useQuoteClock } from '@/components/HKQuoteStatus';
import { hkQuoteTime } from '@/lib/hkQuoteTime';
import RefreshSummary from '@/components/RefreshSummary';
import { refreshHoldings, type RefreshReport } from '@/lib/refreshHoldings';
import { useFxRates } from '@/lib/hooks/useFxRates';
import { ACCOUNT_TYPE_LABELS, ASSET_TYPE_CONFIG, isBankProduct, type AssetType } from '@/types';
import { formatCurrency, formatDualCurrency, formatNumber, formatPercent } from '@/utils/format';
import { lotCostPrice, positionFeeSummary } from '@/lib/tradeFees';

export default function PositionDetailClient() {
  const params = useParams();
  const router = useRouter();
  const positionId = params.id as string;
  const { positions, accounts, trades, lots, deletePosition } = useAppStore();
  const [isRefreshing, setIsRefreshing] = useState(false);

  const { valuation, loading } = useFxRates();
  const [status, setStatus] = useState<RefreshReport | string | null>(null);
  const position = positions.find((p) => p.id === positionId);
  const clock = useQuoteClock(positions);
  const timing = position && hkQuoteTime(position,clock);
  const account = position ? accounts.find((a) => a.id === position.accountId) : undefined;
  const positionTrades = position
    ? trades.filter((t) => t.accountId === position.accountId && t.symbol === position.symbol)
    : [];
  const feeSummary = position
    ? positionFeeSummary(trades, position)
    : { total: 0, hasAnyRecorded: false, unrecordedCount: 0 };

  const handleRefreshPrice = async () => {
    if (!position || isRefreshing) return;
    if (position.assetType === 'bank_wealth_management' || position.assetType === 'bank_cash') {
      return;
    }

    setIsRefreshing(true);
    try {
      setStatus(null);
      setStatus(await refreshHoldings([position]));
    } catch {
      setStatus('更新中断，请重试');
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleDelete = () => {
    if (confirm('确定要删除这条持仓吗？')) {
      const result = deletePosition(positionId);
      if (result.success) router.replace('/positions');
      else window.alert(result.error || '删除失败');
    }
  };

  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString('zh-CN', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  };

  const getPriceSourceLabel = (type: AssetType) => {
    if (type === 'fund') return '基金净值';
    if (type === 'stock') return '股票价格';
    return '手动更新';
  };

  if (!position) {
    return (
      <div className="flex flex-col min-h-screen bg-zinc-50 text-zinc-900">
        <header className="bg-white/80 backdrop-blur-md border-b border-zinc-200 shadow-sm">
          <div className="max-w-4xl mx-auto px-4 py-5">
            <Link
              href="/positions"
              className="inline-flex items-center gap-2 text-sm text-zinc-500 hover:text-zinc-700 transition-colors"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M15 19l-7-7 7-7"
                />
              </svg>
              返回持仓明细
            </Link>
          </div>
        </header>
        <main className="flex-1 max-w-4xl mx-auto w-full px-4 py-10">
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="w-16 h-16 mb-4 rounded-full bg-zinc-100 flex items-center justify-center">
              <svg
                className="w-8 h-8 text-zinc-400"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1.5}
                  d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                />
              </svg>
            </div>
            <h2 className="text-lg font-medium text-zinc-700 mb-1">持仓不存在</h2>
            <p className="text-sm text-zinc-500">该持仓可能已被删除</p>
          </div>
        </main>
      </div>
    );
  }

  const accountCurrency = account?.currency ?? 'CNY';
  const currency = getPositionCurrency(position.symbol,position.assetType,position.currency,accountCurrency);
  const rate = rateOf(valuation, currency);
  const currentValue = position.currentPrice * position.quantity;
  const costBasis = position.avgCost * position.quantity;
  const pnlAmount = currentValue - costBasis;
  const pnlPercent = costBasis > 0 ? ((currentValue - costBasis) / costBasis) * 100 : 0;
  const assetConfig = ASSET_TYPE_CONFIG[position.assetType];
  const isBank = isBankProduct(position.assetType);
  const canAutoRefresh = !isBank;

  const pnlColor =
    pnlAmount > 0 ? 'text-red-500' : pnlAmount < 0 ? 'text-green-600' : 'text-zinc-400';

  return (
    <div className="flex flex-col min-h-screen bg-zinc-50 text-zinc-900">
      <header className="bg-white/80 backdrop-blur-md border-b border-zinc-200 shadow-sm">
        <div className="max-w-4xl mx-auto px-4 py-5">
          <Link
            href="/positions"
            className="inline-flex items-center gap-2 text-sm text-zinc-500 hover:text-zinc-700 transition-colors mb-4"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M15 19l-7-7 7-7"
              />
            </svg>
            返回持仓明细
          </Link>
          <div className="flex items-start justify-between">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">{position.name}</h1>
              <div className="flex items-center gap-2 mt-1">
                <span className="text-sm text-zinc-500">{position.symbol}</span>
                <span className={`text-xs px-1.5 py-0.5 rounded border ${assetConfig.color}`}>
                  {assetConfig.label}
                </span>
                <span className="text-xs text-zinc-500">
                  {position.quote ? position.quote.source+" · "+(Number.isFinite(Date.parse(position.quote.timestamp)) ? formatBusinessDateTime(position.quote.timestamp) : position.quote.timestamp) : getPriceSourceLabel(position.assetType)}
                  {timing && <span className={timing.delayed ? 'text-amber-700' : ''}> · {timing.label}</span>}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {canAutoRefresh && (
                <button
                  onClick={handleRefreshPrice}
                  disabled={isRefreshing}
                  className="flex items-center gap-2 px-3 py-1.5 bg-zinc-100 hover:bg-zinc-200 text-zinc-700 border border-zinc-300 rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
                >
                  <svg
                    className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`}
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                    />
                  </svg>
                  更新价格
                </button>
              )}
              <button
                onClick={handleDelete}
                className="px-3 py-1.5 text-sm text-red-500 hover:text-red-600 hover:bg-red-50 border border-red-200 rounded-lg transition-colors"
              >
                删除
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-4xl mx-auto w-full px-4 py-6">
        <div className="bg-white border border-zinc-200 rounded-2xl p-6 mb-6 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <span className="text-sm text-zinc-500">
              {isBank ? '收益金额' : '浮盈亏'}
            </span>
            <span className={`text-lg font-semibold ${pnlColor}`}>
              {pnlAmount >= 0 ? '+' : '-'}{formatDualCurrency(Math.abs(pnlAmount), currency)}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm text-zinc-500">
              {isBank ? '收益率' : '浮盈亏率'}
            </span>
            <span className={`text-lg font-semibold ${pnlColor}`}>{formatPercent(pnlPercent)}</span>
          </div>
        </div>

        <div className="bg-white border border-zinc-200 rounded-2xl p-6 mb-6 shadow-sm">
          <h2 className="text-base font-medium text-zinc-900 mb-4">基本信息</h2>
          <div className="space-y-4">
            <div className="flex items-center justify-between py-2 border-b border-zinc-100">
              <span className="text-sm text-zinc-500">所属账户</span>
              <span className="text-sm text-zinc-900">
                {account?.name ?? '未知账户'}
                {account && (
                  <span className="ml-2 text-xs text-zinc-400">
                    ({ACCOUNT_TYPE_LABELS[account.type]})
                  </span>
                )}
              </span>
            </div>
            <div className="flex items-center justify-between py-2 border-b border-zinc-100">
              <span className="text-sm text-zinc-500">买入日期</span>
              <span className="text-sm text-zinc-900">
                {position.buyDate
                  ? formatDate(position.buyDate)
                  : formatDate(position.createdAt)}
              </span>
            </div>
            <div className="flex items-center justify-between py-2">
              <span className="text-sm text-zinc-500">最后更新</span>
              <span className="text-sm text-zinc-900">{formatDate(position.updatedAt)}</span>
            </div>
          </div>
        </div>

        <div className="bg-white border border-zinc-200 rounded-2xl p-6 shadow-sm">
          <h2 className="text-base font-medium text-zinc-900 mb-4">持仓详情</h2>
          <div className="grid grid-cols-2 gap-6">
            <div className="space-y-4">
              <div className="py-2 border-b border-zinc-100">
                <span className="text-xs text-zinc-500 block mb-1">
                  {isBank ? '购买金额' : '持有数量'}
                </span>
                <span className="text-lg font-medium text-zinc-900">
                  {isBank
                    ? formatDualCurrency(position.quantity, currency)
                    : formatNumber(position.quantity, 4)}
                </span>
              </div>
              <div className="py-2 border-b border-zinc-100">
                <span className="text-xs text-zinc-500 block mb-1">
                  {isBank ? '购买净值' : '成本价'}
                </span>
                <span className="text-lg font-medium text-zinc-900">
                  {position.assetType === 'fund' ? formatNumber(position.avgCost, 4) : formatDualCurrency(position.avgCost, currency)}
                </span>
              </div>
            </div>
            <div className="space-y-4">
              <div className="py-2 border-b border-zinc-100">
                <span className="text-xs text-zinc-500 block mb-1">
                  {isBank ? '当前净值' : '现价'}
                </span>
                <span className="text-lg font-medium text-zinc-900">
                  {position.assetType === 'fund' ? formatNumber(position.currentPrice, 4) : formatDualCurrency(position.currentPrice, currency)}
                </span>
              </div>
              <div className="py-2 border-b border-zinc-100">
                <span className="text-xs text-zinc-500 block mb-1">
                  {isBank ? '当前价值' : '市值'}
                </span>
                <span className="text-lg font-medium text-zinc-900">
                  {formatDualCurrency(currentValue, currency)}
                </span>
                {currency !== 'CNY' && <p className="mt-1 text-sm text-zinc-600">
                  {validRate(rate) ? <>折算人民币 {formatCurrency(currentValue * rate)}
                    <span className="block text-xs text-zinc-500">{valuation.sources?.[currency]}</span></>
                    : loading ? '正在获取汇率…' : currency + ' 汇率暂缺'}
                </p>}
                <RefreshSummary report={status}/>
              </div>
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-zinc-100">
            <div className="flex items-center justify-between">
              <span className="text-sm text-zinc-500">
                {isBank ? '购买成本' : '成本合计'}
              </span>
              <span className="text-sm text-zinc-700">{formatDualCurrency(costBasis, currency)}</span>
            </div>
            {!isBank && (
              <div className="mt-4 rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-sm">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-zinc-500">成本口径</span>
                  <span className="text-right text-zinc-700">数量 × 持仓平均成本价</span>
                </div>
                <div className="mt-2 flex items-center justify-between gap-4">
                  <span className="text-zinc-500">已记录费用</span>
                  <span className="text-right text-zinc-700">
                    {feeSummary.hasAnyRecorded ? formatDualCurrency(feeSummary.total, accountCurrency) : '未记录'}
                    {feeSummary.unrecordedCount > 0 ? `（${feeSummary.unrecordedCount} 笔未填写）` : ''}
                  </span>
                </div>
                <div className="mt-2 flex items-start justify-between gap-4">
                  <span className="text-zinc-500">当前浮盈亏</span>
                  <span className="max-w-xs text-right text-zinc-700">市值减去持仓成本。买入手续费计入成本，卖出手续费从卖出收入扣除。</span>
                </div>
              </div>
            )}
          </div>
        </div>

        {positionTrades.length > 0 && (
          <div className="bg-white border border-zinc-200 rounded-2xl p-6 shadow-sm">
            <h2 className="text-base font-medium text-zinc-900 mb-4">交易记录</h2>
            <div className="space-y-2">
              {positionTrades.slice(0, 5).map((trade) => {
                const isBuy = trade.type === 'buy';
                return (
                  <div
                    key={trade.id}
                    className="flex items-center justify-between py-2 border-b border-zinc-100 last:border-0"
                  >
                    <div className="flex items-center gap-2">
                      <span className={`text-xs font-medium px-2 py-0.5 rounded ${
                        isBuy ? 'bg-blue-100 text-blue-600' : 'bg-red-100 text-red-500'
                      }`}>
                        {isBuy ? '买入' : '卖出'}
                      </span>
                      <span className="text-sm text-zinc-600">
                        {trade.quantity} @ {position.assetType === 'fund' ? formatNumber(trade.price, 4) : formatDualCurrency(trade.price, currency)}
                      </span>
                    </div>
                    <div className="text-right">
                      <span className={`text-sm font-medium ${
                        isBuy ? 'text-blue-600' : 'text-red-500'
                      }`}>
                        {isBuy ? '-' : '+'}{formatDualCurrency(trade.settlementCny ?? trade.total, trade.settlementCny!=null ? 'CNY' : currency)}
                      </span>
                      <p className="text-xs text-zinc-400">
                        {new Date(trade.executedAt).toLocaleDateString('zh-CN')}
                      </p>
                    </div>
                  </div>
                );
              })}
              {positionTrades.length > 5 && (
                <Link
                  href="/trades"
                  className="block text-center text-sm text-blue-500 hover:text-blue-600 py-2"
                >
                  查看全部 {positionTrades.length} 笔交易 →
                </Link>
              )}
            </div>
          </div>
        )}

        {(() => {
          const activeLots = lots.filter(
            (l) => l.positionId === positionId && !l.deletedAt && l.remainingQuantity > 0
          );
          if (activeLots.length === 0) return null;

          return (
            <div className="bg-white border border-zinc-200 rounded-2xl p-6 shadow-sm">
              <h2 className="text-base font-medium text-zinc-900 mb-4">买入批次 · 成本含买入费用</h2>
              <div className="space-y-3">
                {activeLots.map((lot) => {
                  const lotValue = lot.remainingQuantity * position.currentPrice;
                  const lotCost = lot.remainingQuantity * lotCostPrice(lot,trades);
                  const lotPnl = lotValue - lotCost;
                  const lotPnlPercent = lotCost > 0 ? (lotPnl / lotCost) * 100 : 0;
                  const lotPnlColor = lotPnl >= 0 ? 'text-red-500' : 'text-green-600';

                  return (
                    <div
                      key={lot.id}
                      className="flex items-center justify-between py-3 border-b border-zinc-100 last:border-0"
                    >
                      <div className="flex-1">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="text-sm font-medium text-zinc-900">
                            {formatNumber(lot.remainingQuantity, 4)}
                          </span>
                          <span className="text-xs text-zinc-500">
                            @ {position.assetType === 'fund'
                              ? formatNumber(lot.price, 4)
                              : formatDualCurrency(lot.price, currency)}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 text-xs text-zinc-400">
                          <span>买入 {new Date(lot.executedAt).toLocaleDateString('zh-CN')}</span>
                          <span>成本 {formatDualCurrency(lotCost, currency)}</span>
                        </div>
                      </div>
                      <div className="text-right ml-4">
                        <div className={`text-sm font-medium ${lotPnlColor}`}>
                          {lotPnl >= 0 ? '+' : ''}{formatDualCurrency(lotPnl, currency)}
                        </div>
                        <div className={`text-xs ${lotPnlColor}`}>
                          {lotPnlPercent >= 0 ? '+' : ''}{lotPnlPercent.toFixed(2)}%
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="mt-4 pt-3 border-t border-zinc-200">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-zinc-500">累计成本</span>
                  <span className="text-sm font-medium text-zinc-700">
                    {formatDualCurrency(
                      activeLots.reduce((sum, l) => sum + l.remainingQuantity * lotCostPrice(l, trades), 0),
                      currency
                    )}
                  </span>
                </div>
              </div>
            </div>
          );
        })()}
      </main>
    </div>
  );
}
