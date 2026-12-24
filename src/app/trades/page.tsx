'use client';

import Icon from '@/components/Icon';

import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { getBusinessDate, ledgerDate, localDateTimeInput } from '@/lib/businessDate';
import { useFxRates } from '@/lib/hooks/useFxRates';
import { historicRate } from '@/lib/returnEngine';
import { inferCurrencyFromSymbol, rateOf, validRate } from '@/lib/fx';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAppStore } from '@/lib/store';
import { searchSymbols, type SymbolInfo } from '@/lib/symbolLookup';
import type { AssetType, CashAdjustmentCategory } from '@/types';
import { ACCOUNT_TYPE_LABELS, ASSET_TYPES, ASSET_TYPE_CONFIG, isBankProduct } from '@/types';
import { formatFeeDisplay, tradeCashWithFees } from '@/lib/tradeFees';
import { formatCurrency } from '@/utils/format';

const ADJUSTMENT_LABELS: Record<CashAdjustmentCategory, string> = { dividend: '股息', interest: '利息', tax: '税费', fee: '其他费用' };

interface FormData {
  accountId: string;
  assetType: AssetType;
  symbol: string;
  name: string;
  type: 'buy' | 'sell';
  quantity: string;
  price: string;
  settlement?: string;
  fees: string;
  executedAt: string;
}

const initialFormData: FormData = {
  accountId: '',
  assetType: 'stock',
  symbol: '',
  name: '',
  type: 'buy',
  quantity: '',
  price: '',
  fees: '0',
  executedAt: localDateTimeInput(),
};

export default function TradesPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { trades, accounts, positions, snapshots, cashAdjustments, executeTrade, updateTrade, deleteTrade, addCashAdjustment, deleteCashAdjustment } = useAppStore();
  const { rates } = useFxRates();
  const startWithNewTrade = searchParams.get('new') === '1';
  const [isModalOpen, setIsModalOpen] = useState(() => startWithNewTrade && accounts.length > 0);
  const [editingTradeId, setEditingTradeId] = useState<string | null>(null);
  const [formData, setFormData] = useState<FormData>(() => startWithNewTrade && accounts.length > 0
    ? { ...initialFormData, executedAt: localDateTimeInput(), accountId: accounts[0].id }
    : initialFormData);
  const [errors, setErrors] = useState<Partial<Record<keyof FormData, string>>>({});
  const [symbolSuggestions, setSymbolSuggestions] = useState<SymbolInfo[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [tradeResult, setTradeResult] = useState<{ success: boolean; message: string } | null>(() => startWithNewTrade && accounts.length === 0
    ? { success: false, message: '请先添加账户' }
    : null);
  const [historyQuery, setHistoryQuery] = useState('');
  const [historyType, setHistoryType] = useState<'all' | 'buy' | 'sell'>('all');
  const [historyAccountId, setHistoryAccountId] = useState('all');
  const [historyPeriod, setHistoryPeriod] = useState<'all' | '30d' | '90d' | 'year'>('all');
  const [historySort, setHistorySort] = useState<'newest' | 'oldest'>('newest');
  const [isAdjustmentOpen, setIsAdjustmentOpen] = useState(false);
  const [adjustmentForm, setAdjustmentForm] = useState({ accountId: '', category: 'dividend' as CashAdjustmentCategory, amount: '', symbol: '', note: '', occurredAt: localDateTimeInput() });
  const suggestionRef = useRef<HTMLDivElement>(null);

  // Close suggestions when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (suggestionRef.current && !suggestionRef.current.contains(event.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Clear result after 3 seconds
  useEffect(() => {
    if (tradeResult) {
      const timer = setTimeout(() => setTradeResult(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [tradeResult]);

  const handleSymbolSearch = useCallback((query: string) => {
    if (query.length < 1) {
      setSymbolSuggestions([]);
      setShowSuggestions(false);
      return;
    }
    const results = searchSymbols(query, formData.assetType === 'fund' ? 'fund' : 'stock');
    setSymbolSuggestions(results);
    setShowSuggestions(results.length > 0);
  }, [formData.assetType]);

  const selectSuggestion = (info: SymbolInfo) => {
    setFormData((prev) => ({
      ...prev,
      symbol: info.symbol,
      name: info.name,
      assetType: info.assetType,
    }));
    setSymbolSuggestions([]);
    setShowSuggestions(false);
  };

  const handleAssetTypeChange = (type: AssetType) => {
    setFormData((prev) => ({
      ...prev,
      assetType: type,
      symbol: '',
      name: '',
    }));
    setSymbolSuggestions([]);
    setShowSuggestions(false);
  };

  const getAccountBalance = (accountId: string) => {
    const account = accounts.find((a) => a.id === accountId);
    return account?.balance ?? 0;
  };

  const getAccountCurrency = (accountId: string) => {
    const account = accounts.find((a) => a.id === accountId);
    return account?.currency ?? 'CNY';
  };

  const getPositionQuantity = (accountId: string, symbol: string, assetType: AssetType) => {
    const position = positions.find(
      (p) => p.accountId === accountId && p.symbol.toUpperCase() === symbol.toUpperCase() && p.assetType === assetType
    );
    return position?.quantity ?? 0;
  };

  const accountPositions = useMemo(
    () => positions.filter((position) => position.accountId === formData.accountId && position.quantity > 0),
    [positions, formData.accountId]
  );

  const selectPositionForSale = (positionId: string) => {
    const position = accountPositions.find((item) => item.id === positionId);
    if (!position) return;
    setFormData((prev) => ({
      ...prev,
      assetType: position.assetType,
      symbol: position.symbol,
      name: position.name,
      quantity: '',
      price: '',
    }));
    setErrors({});
  };

  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const validateForm = (): boolean => {
    const newErrors: Partial<Record<keyof FormData, string>> = {};
    if (!formData.accountId) newErrors.accountId = '请选择账户';
    if (!formData.symbol.trim()) newErrors.symbol = '请输入代码或名称';
    if (!formData.name.trim()) newErrors.name = '请输入产品名称';
    if (!formData.quantity || parseFloat(formData.quantity) <= 0)
      newErrors.quantity = '请输入有效的数量';
    if (!formData.price || parseFloat(formData.price) < 0)
      newErrors.price = '请输入有效的价格';
    if (parseFloat(formData.fees) < 0)
      newErrors.fees = '手续费不能为负数';
    const stockCurrency = inferCurrencyFromSymbol(formData.symbol);
    if (southbound && (!validRate(Number(formData.settlement)) || Number(formData.settlement)<0.01)) {
      newErrors.settlement = '请填写交割单中的人民币成交额（不含费用）';
    }
    if (!southbound && formData.assetType === 'stock' && formData.symbol && stockCurrency !== getAccountCurrency(formData.accountId)) {
      newErrors.accountId = `请使用 ${stockCurrency} 账户记录该交易，避免按错误币种扣款。`;
    }
    if (Date.parse(formData.executedAt)>Date.now()) newErrors.executedAt = '成交时间不能晚于现在';
    if (!formData.executedAt) newErrors.executedAt = '请选择交易时间';
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = () => {
    if (!validateForm()) return;

    const quantity = parseFloat(formData.quantity);
    const price = parseFloat(formData.price);
    const fees = parseFloat(formData.fees || '0');
    const total = quantity * price;
    const currency = getAccountCurrency(formData.accountId);
    const settlementCny = southbound ? Number(formData.settlement) : undefined;
    const fxToCny = ledgerDate(new Date(formData.executedAt).toISOString()) === getBusinessDate() && validRate(rateOf(rates,currency))
      ? rateOf(rates,currency) : undefined;

    if (editingTradeId) {
      const result = updateTrade(editingTradeId, {
        accountId: formData.accountId,
        assetType: formData.assetType,
        symbol: formData.symbol.trim().toUpperCase(),
        name: formData.name.trim(),
        type: formData.type,
        quantity,
        price,
        total,
        fees, settlementCny, fxToCny,
        executedAt: new Date(formData.executedAt).toISOString(),
      });
      if (result.success) {
        setTradeResult({ success: true, message: '交易记录已更新！' });
        handleClose();
      } else {
        setTradeResult({ success: false, message: result.error || '更新失败' });
      }
      return;
    }

    // Calculate preview
    const previewTotal = (settlementCny ?? total) + fees;

    if (formData.type === 'buy') {
      const balance = getAccountBalance(formData.accountId);
      if (previewTotal > balance) {
        setErrors({ ...errors, quantity: `余额不足，需要 ${formatCurrency(previewTotal, currency)}，当前可用 ${formatCurrency(balance, currency)}` });
        return;
      }
    } else {
      const available = getPositionQuantity(formData.accountId, formData.symbol, formData.assetType);
      if (quantity > available) {
        setErrors({ ...errors, quantity: `持仓不足，当前持有 ${available}，需要卖出 ${quantity}` });
        return;
      }
    }

    const tradeData = {
      accountId: formData.accountId,
      assetType: formData.assetType,
      symbol: formData.symbol.trim().toUpperCase(),
      name: formData.name.trim(),
      type: formData.type,
      quantity,
      price,
      total,
      fees, settlementCny, fxToCny,
      executedAt: new Date(formData.executedAt).toISOString(),
    };
    const result = editingTradeId
      ? updateTrade(editingTradeId, tradeData)
      : executeTrade(tradeData);

    if (result.success) {
      setTradeResult({ success: true, message: editingTradeId ? '交易记录已更新！' : `${formData.type === 'buy' ? '买入' : '卖出'}成功！` });
      handleClose();
    } else {
      setTradeResult({ success: false, message: result.error || '交易失败' });
    }
  };

  const handleClose = () => {
    setEditingTradeId(null);
    setFormData(initialFormData);
    setErrors({});
    setSymbolSuggestions([]);
    setShowSuggestions(false);
    setIsModalOpen(false);
    if (searchParams.get('new') === '1') router.replace('/trades');
  };

  const openEditModal = (tradeId: string) => {
    const trade = trades.find((item) => item.id === tradeId);
    if (!trade) return;
    setEditingTradeId(tradeId);
    setFormData({
      accountId: trade.accountId,
      assetType: trade.assetType,
      symbol: trade.symbol,
      name: trade.name,
      type: trade.type,
      quantity: String(trade.quantity),
      price: String(trade.price),
      settlement: trade.settlementCny?.toString(),
      fees: String(trade.fees ?? 0),
      executedAt: localDateTimeInput(new Date(trade.executedAt)),
    });
    setErrors({});
    setIsModalOpen(true);
  };

  const handleDeleteTrade = (tradeId: string) => {
    if (!window.confirm('确定删除这条交易记录吗？系统会同步回滚对应的账户余额、持仓和买入批次。')) return;
    const result = deleteTrade(tradeId);
    setTradeResult(result.success
      ? { success: true, message: '交易记录已删除' }
      : { success: false, message: result.error || '删除失败' });
  };

  const openAddModal = (type: 'buy' | 'sell' = 'buy') => {
    if (accounts.length === 0) {
      setTradeResult({ success: false, message: '请先添加账户' });
      return;
    }
    setEditingTradeId(null);
    setFormData({ ...initialFormData, executedAt: localDateTimeInput(), accountId: accounts[0].id, type });
    setIsModalOpen(true);
  };


  const currency = formData.accountId ? getAccountCurrency(formData.accountId) : 'CNY';
  const balance = formData.accountId ? getAccountBalance(formData.accountId) : 0;
  const availableQuantity = formData.accountId && formData.symbol
    ? getPositionQuantity(formData.accountId, formData.symbol, formData.assetType)
    : 0;
  const southbound = currency==='CNY' && formData.assetType==='stock' && inferCurrencyFromSymbol(formData.symbol)==='HKD';
  const calculatedTotal = southbound ? Number(formData.settlement) : (parseFloat(formData.quantity) || 0) * (parseFloat(formData.price) || 0);
  const calculatedFees = parseFloat(formData.fees) || 0;

  const filteredTrades = useMemo(() => {
    const now = new Date();
    const periodStart = new Date(now);
    if (historyPeriod === '30d') periodStart.setDate(now.getDate() - 30);
    if (historyPeriod === '90d') periodStart.setDate(now.getDate() - 90);
    if (historyPeriod === 'year') {
      periodStart.setMonth(0, 1);
      periodStart.setHours(0, 0, 0, 0);
    }
    const query = historyQuery.trim().toLowerCase();
    return trades
      .filter((trade) => historyType === 'all' || trade.type === historyType)
      .filter((trade) => historyAccountId === 'all' || trade.accountId === historyAccountId)
      .filter((trade) => historyPeriod === 'all' || new Date(trade.executedAt) >= periodStart)
      .filter((trade) => !query || trade.name.toLowerCase().includes(query) || trade.symbol.toLowerCase().includes(query))
      .sort((a, b) => {
        const diff = new Date(b.executedAt).getTime() - new Date(a.executedAt).getTime();
        return historySort === 'newest' ? diff : -diff;
      });
  }, [trades, historyType, historyAccountId, historyPeriod, historyQuery, historySort]);

  const historySummary = filteredTrades.reduce((summary, trade) => {
    const currency = accounts.find(account => account.id === trade.accountId)?.currency || 'CNY';
    const rate=historicRate(currency,ledgerDate(trade.executedAt),snapshots,trade.fxToCny);
    summary.notional += (trade.settlementCny ?? trade.total) * rate;
    summary.fees += trade.fees ? trade.fees * rate : 0;
    if (trade.type === 'buy') summary.buyCount += 1;
    else summary.sellCount += 1;
    return summary;
  }, { notional: 0, fees: 0, buyCount: 0, sellCount: 0 });

  const hasHistoryFilters = historyQuery || historyType !== 'all' || historyAccountId !== 'all' || historyPeriod !== 'all';
  const clearHistoryFilters = () => {
    setHistoryQuery('');
    setHistoryType('all');
    setHistoryAccountId('all');
    setHistoryPeriod('all');
  };

  const openAdjustment = () => {
    if (accounts.length === 0) {
      setTradeResult({ success: false, message: '请先添加账户' });
      return;
    }
    setAdjustmentForm({ accountId: accounts[0].id, category: 'dividend', amount: '', symbol: '', note: '', occurredAt: localDateTimeInput() });
    setIsAdjustmentOpen(true);
  };

  const submitAdjustment = () => {
    const account = accounts.find((item) => item.id === adjustmentForm.accountId);
    const amount = Number(adjustmentForm.amount);
    if (!account || !Number.isFinite(amount) || amount <= 0 || !adjustmentForm.occurredAt) {
      setTradeResult({ success: false, message: '请完整填写账户、金额和日期' });
      return;
    }
    const rate = rateOf(rates, account.currency);
    const fxToCny = ledgerDate(new Date(adjustmentForm.occurredAt).toISOString()) === getBusinessDate() && validRate(rate) ? rate : undefined;
    const result = addCashAdjustment({ fxToCny, accountId: account.id, category: adjustmentForm.category, amount, currency: account.currency, symbol: adjustmentForm.symbol.trim().toUpperCase() || undefined, note: adjustmentForm.note.trim() || undefined, occurredAt: new Date(adjustmentForm.occurredAt).toISOString() });
    setTradeResult(result.success ? { success: true, message: '收益或费用已记录' } : { success: false, message: result.error || '记录失败' });
    if (result.success) setIsAdjustmentOpen(false);
  };

  return (
    <div className="ledger-page">
      <header>
        <div className="max-w-4xl mx-auto px-4 py-5">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">交易记录</h1>
              <p className="mt-1 text-sm text-zinc-500">
                共 {trades.length} 笔交易
              </p>
            </div>
            <div className="flex gap-2">
              <button onClick={openAdjustment} className="px-4 py-2 bg-white hover:bg-blue-50 text-zinc-700 border border-zinc-300 rounded-lg text-sm font-medium">收益/费用</button>
              <button
                onClick={() => openAddModal('buy')}
                className="flex items-center gap-2 px-4 py-2 bg-blue-100 hover:bg-blue-200 text-blue-600 border border-blue-200 rounded-lg text-sm font-medium transition-colors"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                </svg>
                买入
              </button>
              <button
                onClick={() => openAddModal('sell')}
                className="flex items-center gap-2 px-4 py-2 bg-red-100 hover:bg-red-200 text-red-600 border border-red-200 rounded-lg text-sm font-medium transition-colors"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                </svg>
                卖出
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Result Toast */}
      {tradeResult && (
        <div className={`fixed top-20 left-1/2 -translate-x-1/2 z-[60] px-4 py-3 rounded-lg shadow-xl ${
          tradeResult.success
            ? 'bg-blue-500/90 text-white'
            : 'bg-red-500/90 text-white'
        }`}>
          <div className="flex items-center gap-2">
            {tradeResult.success ? (
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            ) : (
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            )}
            <span className="font-medium">{tradeResult.message}</span>
          </div>
        </div>
      )}

      <main className="flex-1 max-w-5xl mx-auto w-full px-4 py-6 space-y-5">
        {cashAdjustments.length > 0 && (
          <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between"><h2 className="font-medium text-zinc-900">股息、利息与费用</h2><span className="text-xs text-zinc-500">{cashAdjustments.length} 条</span></div>
            <div className="mt-3 divide-y divide-zinc-100">
              {cashAdjustments.slice(0, 8).map((item) => {
                const income = item.category === 'dividend' || item.category === 'interest';
                return <div key={item.id} className="flex items-center justify-between gap-3 py-3 text-sm"><div><p className="font-medium text-zinc-800">{ADJUSTMENT_LABELS[item.category]}{item.symbol ? ` · ${item.symbol}` : ''}</p><p className="text-xs text-zinc-500">{new Date(item.occurredAt).toLocaleDateString('zh-CN')} · {accounts.find((account) => account.id === item.accountId)?.name || '未知账户'}</p></div><div className="flex items-center gap-3"><span className={income ? 'text-red-500' : 'text-zinc-800'}>{income ? '+' : '-'}{formatCurrency(item.amount, item.currency)}</span><button onClick={() => { if (window.confirm('确定删除并回滚这条记录吗？')) deleteCashAdjustment(item.id); }} className="text-xs text-zinc-400 hover:text-red-500">删除</button></div></div>;
              })}
            </div>
          </section>
        )}
        {trades.length > 0 && (
          <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <p className="text-xs font-medium uppercase tracking-[0.18em] text-blue-600">历史交易</p>
                <h2 className="mt-1 text-lg font-semibold text-zinc-900">查询与筛选</h2>
                <p className="mt-1 text-xs text-zinc-500">按时间、方向、账户或产品代码查看已有交易记录。</p>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-xl bg-zinc-50 px-3 py-2"><p className="text-xs text-zinc-400">结果</p><p className="mt-1 text-sm font-semibold text-zinc-800">{filteredTrades.length} 笔</p></div>
                <div className="rounded-xl bg-blue-50 px-3 py-2"><p className="text-xs text-blue-500">买入</p><p className="mt-1 text-sm font-semibold text-blue-700">{historySummary.buyCount} 笔</p></div>
                <div className="rounded-xl bg-red-50 px-3 py-2"><p className="text-xs text-red-400">卖出</p><p className="mt-1 text-sm font-semibold text-red-600">{historySummary.sellCount} 笔</p></div>
                <div className="rounded-xl bg-zinc-50 px-3 py-2"><p className="text-xs text-zinc-500">已记录费用</p><p className="mt-1 text-sm font-semibold text-zinc-700">{formatCurrency(historySummary.fees)}</p></div>
              </div>
            </div>
            <div className="mt-5 grid gap-3 grid-cols-2 lg:grid-cols-6">
              <input value={historyQuery} onChange={(event) => setHistoryQuery(event.target.value)} placeholder="搜索名称或代码" className="rounded-xl border border-zinc-300 px-3 py-2.5 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 col-span-2" />
              <select value={historyType} onChange={(event) => setHistoryType(event.target.value as typeof historyType)} className="rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-blue-500">
                <option value="all">全部方向</option><option value="buy">买入</option><option value="sell">卖出</option>
              </select>
              <select value={historyAccountId} onChange={(event) => setHistoryAccountId(event.target.value)} className="rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-blue-500">
                <option value="all">全部账户</option>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
              </select>
              <select value={historyPeriod} onChange={(event) => setHistoryPeriod(event.target.value as typeof historyPeriod)} className="rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-blue-500">
                <option value="all">全部时间</option><option value="30d">近 30 天</option><option value="90d">近 90 天</option><option value="year">今年</option>
              </select>
              <select value={historySort} onChange={(event) => setHistorySort(event.target.value as typeof historySort)} className="rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-blue-500">
                <option value="newest">最新优先</option><option value="oldest">最早优先</option>
              </select>
            </div>
          </section>
        )}

        {trades.length === 0 ? (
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
                  d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4"
                />
              </svg>
            </div>
            <h2 className="text-lg font-medium text-zinc-700 mb-1">暂无交易记录</h2>
            <p className="text-sm text-zinc-500">{accounts.length ? '记录买卖后，持仓和现金余额会自动更新。' : '先添加账户并填写可用余额，再记录交易。'}</p>
            {accounts.length ? <button className="primary mt-5" onClick={() => openAddModal('buy')}>记录买入</button> : <Link href="/accounts?new=1" className="primary mt-5">添加账户</Link>}
          </div>
        ) : filteredTrades.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-zinc-300 bg-white py-16 text-center">
            <h2 className="text-base font-medium text-zinc-700">没有符合条件的交易</h2>
            <p className="mt-1 text-sm text-zinc-500">可以调整搜索关键词或筛选条件。</p>
            {hasHistoryFilters && <button onClick={clearHistoryFilters} className="mt-4 rounded-xl bg-blue-50 px-4 py-2 text-sm font-medium text-blue-600 hover:bg-blue-100">清除筛选</button>}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1 pb-1">
              <p className="text-sm font-medium text-zinc-700">交易明细</p>
              <p className="text-xs text-zinc-500">筛选成交金额 {formatCurrency(historySummary.notional)}</p>
            </div>
            {filteredTrades.map((trade) => {
              const assetConfig = ASSET_TYPE_CONFIG[trade.assetType];
              const isBuy = trade.type === 'buy';
              const currency = getAccountCurrency(trade.accountId);
              const feeDisplay = formatFeeDisplay(trade);
              const cashWithFees = tradeCashWithFees(trade);

              return (
                <div
                  key={trade.id}
                  className="bg-white border border-zinc-200 rounded-xl p-4 hover:border-zinc-300 hover:shadow-sm transition-colors"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1.5">
                        <span className={`text-xs font-medium px-2 py-0.5 rounded ${
                          isBuy ? 'bg-blue-100 text-blue-600' : 'bg-red-100 text-red-500'
                        }`}>
                          {isBuy ? '买入' : '卖出'}
                        </span>
                        <h3 className="text-base font-medium text-zinc-900 truncate">
                          {trade.name}
                        </h3>
                        <span className="text-xs text-zinc-500 bg-zinc-100 px-1.5 py-0.5 rounded">
                          {trade.symbol}
                        </span>
                        <span className={`text-xs px-1.5 py-0.5 rounded border ${assetConfig.color}`}>
                          {assetConfig.label}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-zinc-500">
                        <span>{formatDate(trade.executedAt)}</span>
                        <span className="text-zinc-400">|</span>
                        <span>{trade.quantity} @ {formatCurrency(trade.price, trade.settlementCny!=null?'HKD':currency)}</span>
                      </div>
                    </div>

                    <div className="text-right ml-4 space-y-0.5">
                      <p className={`text-base font-medium ${isBuy ? 'text-blue-600' : 'text-red-500'}`}>
                        {isBuy ? '买入' : '卖出'} · {formatCurrency(trade.settlementCny ?? trade.total, currency)}
                      </p>
                      <p className="text-xs text-zinc-500">
                        已记录费用：{feeDisplay.amount != null && feeDisplay.amount > 0 ? formatCurrency(feeDisplay.amount, currency) : feeDisplay.label}
                      </p>
                      <p className="text-xs font-medium text-zinc-700">
                        {isBuy ? '含费总支出' : '扣费后收入'}：{formatCurrency(cashWithFees, currency)}
                      </p>
                      <button
                        type="button"
                        onClick={() => openEditModal(trade.id)}
                        className="mt-2 text-xs font-medium text-blue-600 hover:text-blue-700"
                      >
                        修改记录
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteTrade(trade.id)}
                        className="mt-2 ml-3 text-xs font-medium text-red-500 hover:text-red-600"
                      >
                        删除记录
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm"
          onClick={(e) => e.target === e.currentTarget && handleClose()}
        >
          <div className="w-full max-w-lg bg-white border border-zinc-200 rounded-2xl shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-4 bg-white border-b border-zinc-200">
              <h2 className="text-lg font-semibold text-zinc-900">
                {editingTradeId ? '修改交易记录' : formData.type === 'buy' ? '买入' : '卖出'}
              </h2>
              <button
                onClick={handleClose}
                className="w-8 h-8 flex items-center justify-center rounded-lg text-zinc-500 hover:text-zinc-700 hover:bg-zinc-100 transition-colors"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="p-5 space-y-5">
              {/* Buy/Sell Toggle */}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setFormData({ ...formData, settlement:'', type: 'buy' })}
                  className={`flex-1 py-2.5 rounded-lg font-medium transition-colors ${
                    formData.type === 'buy'
                      ? 'bg-blue-500 text-white'
                      : 'bg-zinc-100 text-zinc-600 hover:text-zinc-900'
                  }`}
                >
                  买入
                </button>
                <button
                  type="button"
                  onClick={() => setFormData({ ...formData, settlement:'', type: 'sell' })}
                  className={`flex-1 py-2.5 rounded-lg font-medium transition-colors ${
                    formData.type === 'sell'
                      ? 'bg-red-500 text-white'
                      : 'bg-zinc-100 text-zinc-600 hover:text-zinc-900'
                  }`}
                >
                  卖出
                </button>
              </div>

              {/* Account Selection */}
              <div>
                <label className="block text-sm font-medium text-zinc-700 mb-1.5">
                  账户 <span className="text-red-500">*</span>
                </label>
                <select
                  value={formData.accountId}
                  onChange={(e) => setFormData({ ...formData, settlement:'', accountId: e.target.value })}
                  className={`w-full px-3.5 py-2.5 bg-white border rounded-lg text-zinc-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors cursor-pointer ${
                    errors.accountId ? 'border-red-500' : 'border-zinc-300'
                  }`}
                >
                  <option value="">选择账户</option>
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({ACCOUNT_TYPE_LABELS[acc.type]}) - 余额: {formatCurrency(acc.balance, acc.currency)}
                    </option>
                  ))}
                </select>
                {errors.accountId && (
                  <p className="mt-1 text-xs text-red-500">{errors.accountId}</p>
                )}
              </div>

              {/* Balance Info */}
              {formData.accountId && (
                <div className={`p-3 rounded-lg border ${
                  formData.type === 'buy'
                    ? 'bg-blue-50 border-blue-200'
                    : 'bg-red-50 border-red-200'
                }`}>
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-zinc-400">
                      {formData.type === 'buy' ? '可用余额' : '可卖数量'}
                    </span>
                    <span className={`font-medium ${
                      formData.type === 'buy' ? 'text-blue-600' : 'text-red-500'
                    }`}>
                      {formData.type === 'buy'
                        ? formatCurrency(balance, currency)
                        : availableQuantity.toLocaleString('zh-CN', { maximumFractionDigits: 4 })}
                    </span>
                  </div>
                </div>
              )}

              {/* Asset Type Selection */}
              {formData.type === 'sell' ? (
                <div>
                  <label className="block text-sm font-medium text-zinc-700 mb-1.5">
                    选择持仓 <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={accountPositions.find((position) => position.symbol === formData.symbol && position.assetType === formData.assetType)?.id || ''}
                    onChange={(event) => selectPositionForSale(event.target.value)}
                    className="w-full px-3.5 py-2.5 bg-white border border-zinc-300 rounded-lg text-zinc-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="">请选择要卖出的股票或基金</option>
                    {accountPositions.map((position) => (
                      <option key={position.id} value={position.id}>
                        {position.name} ({position.symbol}) · 持有 {position.quantity.toLocaleString('zh-CN')}
                      </option>
                    ))}
                  </select>
                  {accountPositions.length === 0 && (
                    <p className="mt-1 text-xs text-zinc-500">该账户暂无可卖出的股票或基金。</p>
                  )}
                </div>
              ) : null}

              <div className={formData.type === 'sell' ? 'hidden' : ''}>
                <label className="block text-sm font-medium text-zinc-700 mb-1.5">
                  资产类型 <span className="text-red-500">*</span>
                </label>
                <div className="grid grid-cols-4 gap-2">
                  {ASSET_TYPES.map((type) => {
                    const config = ASSET_TYPE_CONFIG[type];
                    const isSelected = formData.assetType === type;
                    return (
                      <button
                        key={type}
                        type="button"
                        onClick={() => handleAssetTypeChange(type)}
                        className={`flex flex-col items-center gap-1 p-2 rounded-lg border transition-all text-xs ${
                          isSelected
                            ? `${config.color} border-current`
                            : 'bg-zinc-50 border-zinc-300 text-zinc-600 hover:border-zinc-400'
                        }`}
                      >
                        <Icon name={config.icon} size={18}/>
                        <span className="font-medium">{config.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Symbol Search with Autocomplete */}
              <div className={`relative ${formData.type === 'sell' ? 'hidden' : ''}`} ref={suggestionRef}>
                <label className="block text-sm font-medium text-zinc-700 mb-1.5">
                  代码 / 名称 <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  value={formData.symbol}
                  onChange={(e) => {
                    const value = e.target.value.toUpperCase();
                    setFormData({ ...formData, settlement:'', symbol: value });
                    handleSymbolSearch(value);
                  }}
                  onFocus={() => {
                    if (symbolSuggestions.length > 0) setShowSuggestions(true);
                  }}
                  placeholder={isBankProduct(formData.assetType) ? '如：招行理财季季宝' : '输入代码或名称搜索'}
                  className={`w-full px-3.5 py-2.5 bg-white border rounded-lg text-zinc-900 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors ${
                    errors.symbol ? 'border-red-500' : 'border-zinc-300'
                  }`}
                />
                {errors.symbol && (
                  <p className="mt-1 text-xs text-red-500">{errors.symbol}</p>
                )}

                {/* Suggestions Dropdown */}
                {showSuggestions && symbolSuggestions.length > 0 && (
                  <div className="absolute z-20 w-full mt-1 bg-white border border-zinc-200 rounded-lg shadow-xl max-h-60 overflow-y-auto">
                    {symbolSuggestions.map((info) => (
                      <button
                        key={`${info.symbol}-${info.exchange}`}
                        type="button"
                        onClick={() => selectSuggestion(info)}
                        className="w-full flex items-center justify-between px-3.5 py-2.5 hover:bg-zinc-50 transition-colors text-left"
                      >
                        <div>
                          <span className="text-sm font-medium text-zinc-900">{info.name}</span>
                          <span className="ml-2 text-xs text-zinc-500">{info.symbol}</span>
                        </div>
                        <span className="text-xs text-zinc-500">{info.exchange}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Name Input */}
              <div>
                <label className="block text-sm font-medium text-zinc-700 mb-1.5">
                  产品名称 <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder="产品名称将自动填充"
                  className={`w-full px-3.5 py-2.5 bg-white border rounded-lg text-zinc-900 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors ${
                    errors.name ? 'border-red-500' : 'border-zinc-300'
                  }`}
                />
                {errors.name && (
                  <p className="mt-1 text-xs text-red-500">{errors.name}</p>
                )}
              </div>

              {/* Quantity & Price */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-zinc-700 mb-1.5">
                    {isBankProduct(formData.assetType) ? '购买份额/金额' : '数量'} <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="number"
                    step={isBankProduct(formData.assetType) ? '0.01' : '0.0001'}
                    min="0"
                    value={formData.quantity}
                    onChange={(e) => setFormData({ ...formData, quantity: e.target.value })}
                    placeholder="0"
                    className={`w-full px-3.5 py-2.5 bg-white border rounded-lg text-zinc-900 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors ${
                      errors.quantity ? 'border-red-500' : 'border-zinc-300'
                    }`}
                  />
                  {errors.quantity && (
                    <p className="mt-1 text-xs text-red-500">{errors.quantity}</p>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-medium text-zinc-700 mb-1.5">
                    单价 <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="number"
                    step="0.001"
                    min="0"
                    value={formData.price}
                    onChange={(e) => setFormData({ ...formData, price: e.target.value })}
                    placeholder="0.00"
                    className={`w-full px-3.5 py-2.5 bg-white border rounded-lg text-zinc-900 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors ${
                      errors.price ? 'border-red-500' : 'border-zinc-300'
                    }`}
                  />
                  {errors.price && (
                    <p className="mt-1 text-xs text-red-500">{errors.price}</p>
                  )}
                </div>
              </div>

              {/* Fees */}
              <div>
                <label className="block text-sm font-medium text-zinc-700 mb-1.5">
                  手续费
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={formData.fees}
                  onChange={(e) => setFormData({ ...formData, fees: e.target.value })}
                  placeholder="未填写"
                  className="w-full px-3.5 py-2.5 bg-white border border-zinc-300 rounded-lg text-zinc-900 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors"
                />
                <p className="mt-1.5 text-xs text-zinc-500">买入费用计入持仓成本，卖出费用从收入中扣除。请按交割单填写。</p>
              </div>

              {/* Trade Time */}
              <div>
                <label className="block text-sm font-medium text-zinc-700 mb-1.5">
                  交易时间 <span className="text-red-500">*</span>
                </label>
                <input
                  type="datetime-local"
                  value={formData.executedAt}
                  onChange={(e) => setFormData({ ...formData, executedAt: e.target.value })}
                  className={`w-full px-3.5 py-2.5 bg-white border rounded-lg text-zinc-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors ${
                    errors.executedAt ? 'border-red-500' : 'border-zinc-300'
                  }`}
                />
                {errors.executedAt && (
                  <p className="mt-1 text-xs text-red-500">{errors.executedAt}</p>
                )}
              </div>

              {/* Summary */}
              {southbound && <div className="rounded-xl bg-blue-50 p-4 text-sm">
                <label>港股通 · 人民币结算金额（不含费用）
                  <input type="number" min="0.01" step="0.01" className="mt-2 block w-full rounded-lg border border-blue-200 bg-white p-3"
                    placeholder="按交割单填写" value={formData.settlement ?? ''}
                    onChange={e=>setFormData({...formData,settlement:e.target.value})}/>
                </label>
                <p className="mt-2 text-xs text-zinc-600">成交单价填港元，结算金额和费用填人民币。{Number(formData.quantity)*Number(formData.price)>0 && Number(formData.settlement)>0 && '实际汇率 '+(Number(formData.settlement)/(Number(formData.quantity)*Number(formData.price))).toFixed(6)}</p>
                {errors.settlement && <p className="text-red-600">{errors.settlement}</p>}
              </div>}
              {formData.quantity && formData.price && (!southbound || formData.settlement) && (
                <div className="p-4 bg-zinc-50 border border-zinc-200 rounded-lg space-y-2">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-zinc-500">交易金额</span>
                    <span className="text-zinc-900">{formatCurrency(calculatedTotal, currency)}</span>
                  </div>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-zinc-500">手续费</span>
                    <span className="text-zinc-900">{formatCurrency(calculatedFees, currency)}</span>
                  </div>
                  <div className="flex items-center justify-between text-sm pt-2 border-t border-zinc-200">
                    <span className="text-zinc-700 font-medium">合计{formData.type === 'buy' ? '支出' : '收入'}</span>
                    <span className={`font-semibold ${
                      formData.type === 'buy' ? 'text-blue-600' : 'text-red-500'
                    }`}>
                      {formatCurrency((formData.type === 'buy' ? -calculatedTotal : calculatedTotal) - calculatedFees, currency, { showSign:true })}
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div className="sticky bottom-0 z-10 flex gap-3 px-5 py-4 bg-white border-t border-zinc-200">
              <button
                onClick={handleClose}
                className="flex-1 px-4 py-2.5 border border-zinc-300 rounded-lg text-zinc-700 hover:bg-zinc-50 transition-colors"
              >
                取消
              </button>
              <button
                onClick={handleSubmit}
                className={`flex-1 px-4 py-2.5 text-white rounded-lg font-medium transition-colors ${
                  formData.type === 'buy'
                    ? 'bg-blue-500 hover:bg-blue-600'
                    : 'bg-red-500 hover:bg-red-600'
                }`}
              >
                {editingTradeId ? '保存修改' : `确认${formData.type === 'buy' ? '买入' : '卖出'}`}
              </button>
            </div>
          </div>
        </div>
      )}
      {isAdjustmentOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label="记录收益或费用">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-lg font-semibold">记录收益或费用</h2>
            <div className="mt-4 space-y-3">
              <select value={adjustmentForm.accountId} onChange={(event) => setAdjustmentForm({ ...adjustmentForm, accountId: event.target.value })} className="w-full rounded-lg border border-zinc-300 px-3 py-2">{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select>
              <select value={adjustmentForm.category} onChange={(event) => setAdjustmentForm({ ...adjustmentForm, category: event.target.value as CashAdjustmentCategory })} className="w-full rounded-lg border border-zinc-300 px-3 py-2">{Object.entries(ADJUSTMENT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
              <input type="number" min="0" step="0.01" value={adjustmentForm.amount} onChange={(event) => setAdjustmentForm({ ...adjustmentForm, amount: event.target.value })} placeholder="金额" className="w-full rounded-lg border border-zinc-300 px-3 py-2" />
              <input value={adjustmentForm.symbol} onChange={(event) => setAdjustmentForm({ ...adjustmentForm, symbol: event.target.value })} placeholder="关联代码（可选）" className="w-full rounded-lg border border-zinc-300 px-3 py-2" />
              <input type="datetime-local" value={adjustmentForm.occurredAt} onChange={(event) => setAdjustmentForm({ ...adjustmentForm, occurredAt: event.target.value })} className="w-full rounded-lg border border-zinc-300 px-3 py-2" />
              <input value={adjustmentForm.note} onChange={(event) => setAdjustmentForm({ ...adjustmentForm, note: event.target.value })} placeholder="备注（可选）" className="w-full rounded-lg border border-zinc-300 px-3 py-2" />
            </div>
            <div className="mt-5 flex justify-end gap-2"><button onClick={() => setIsAdjustmentOpen(false)} className="px-4 py-2 text-zinc-600">取消</button><button onClick={submitAdjustment} className="rounded-lg bg-blue-600 px-4 py-2 text-white">保存</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
