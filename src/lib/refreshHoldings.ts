import { useAppStore } from './store';
import { hkQuoteTime } from './hkQuoteTime';
import { lastSessionOnClosure } from './marketClosures';
import { formatBusinessDateTime, getBusinessDate, ledgerDate } from './businessDate';
import { getPositionCurrency, forValuation, rateOf, validRate } from './fx';
import { refreshFxRates } from './hooks/useFxRates';
import { quoteCode, quoteDay, quoteMeta, refreshPricesByType, type PriceData } from './priceApi';
import type { Position } from '@/types';

function observedTime(value: string) {
  return /^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)?$/.test(value)
    ? value.replace(' ', 'T') + '+08:00' : value;
}

export const outcomeLabels = {
  updated: '已更新', unchanged: '行情无变化', closed: '市场休市', kept: '保留较新价', failed: '失败',
} as const;
type Outcome = keyof typeof outcomeLabels;
type Decision = { status: Outcome; reason: string; accepted: boolean };
type Detail = Decision & { id: string; symbol: string; name: string; account: string };
export type RefreshReport = {
  message: string;
  details: Detail[];
  counts: Record<Outcome, number>;
  success: number;
  failed: number;
};

function failure(reason: string): Decision {
  return { status: 'failed', reason, accepted: false };
}

function reconcile(position: Position, data: PriceData, today: string): Decision {
  const state = useAppStore.getState();
  const { id, symbol, assetType, accountId } = position;
  const live = state.positions.find(p => p.id === id);
  if (!live || live.symbol !== symbol || live.accountId !== accountId || live.assetType !== assetType) {
    return failure('持仓已变动，请重新刷新');
  }
  if ((assetType !== 'stock' && assetType !== 'fund') || data.assetType !== assetType ||
      data.symbol !== quoteCode(symbol, assetType) || !Number.isFinite(data.price) || data.price <= 0 ||
      data.source === 'manual' || data.dataTier === 'stale' || data.valid === false) {
    return failure('报价无效，已保留原价');
  }
  const timestamp = observedTime(data.observedAt || data.timestamp || '');
  if (!Number.isFinite(Date.parse(timestamp))) return failure('缺少有效的报价时间，已保留原价');
  const quote = { ...quoteMeta(data), timestamp };
  const old = live.quote;
  if (old?.tier === 'manual' && old.timestamp !== position.quote?.timestamp) {
    return { status: 'kept', reason: '刷新期间手工价格已修改', accepted: false };
  }
  const oldTime = old?.timestamp && observedTime(old.timestamp);
  const same = live.currentPrice === data.price;
  const last = lastSessionOnClosure(data.symbol, assetType, today);
  const older = old && oldTime && old.tier !== 'manual' && !old.source?.includes('获取时间') &&
    Date.parse(oldTime) > Date.parse(timestamp);
  if (older) {
    const closed = last && ledgerDate(oldTime) === last;
    return {
      status: closed ? 'closed' : same ? 'unchanged' : 'kept',
      reason: (same ? '价格相同，' : '返回的报价较早，') + '沿用 ' + formatBusinessDateTime(oldTime) + ' 的报价',
      accepted: false,
    };
  }
  const day = quoteDay(data);
  if (last && day < last) return failure('报价早于最近交易日 ' + last + '，已保留原价');
  const unchanged = old?.timestamp === timestamp && old.source === quote.source && old.tier === quote.tier && same;
  if (!unchanged) {
    const currency = state.accounts.find(a => a.id === accountId)?.currency || 'CNY';
    if (!state.updatePosition(id, { currentPrice: data.price, quote }).success) return failure('持仓未能更新');
    state.addPriceSnapshot({
      symbol, assetType, date: day, price: data.price,
      currency: getPositionCurrency(symbol, assetType, position.currency, currency),
      source: data.source, dataTier: quote.tier,
    });
  }
  const closed = last && day === last;
  const timing = hkQuoteTime({symbol,assetType,quote},Date.now());
  return {
    status: closed ? 'closed' : same ? 'unchanged' : 'updated',
    reason: (closed ? (same ? '沿用最近行情 · ' : '已补齐最近行情 · ') : '') +
      quote.source + ' · ' + formatBusinessDateTime(timestamp) + (timing ? ' · 刷新时'+timing.label : ''),
    accepted: true,
  };
}

export function applyQuote(position: Position, data: PriceData) {
  return reconcile(position, data, getBusinessDate()).accepted;
}

export async function refreshHoldings(positions: Position[]): Promise<RefreshReport> {
  const groups = new Map<string, Position[]>();
  const symbols: string[] = [];
  const kinds: ('stock' | 'fund')[] = [];
  for (const p of positions) {
    if (!p.symbol || (p.assetType !== 'stock' && p.assetType !== 'fund')) continue;
    const code = quoteCode(p.symbol, p.assetType);
    const key = p.assetType + ':' + code;
    if (!groups.has(key)) {
      groups.set(key, []);
      symbols.push(code);
      kinds.push(p.assetType);
    }
    groups.get(key)?.push(p);
  }

  const decisions = new Map<string, Decision>();
  const [rates, result] = await Promise.all([
    refreshFxRates(),
    refreshPricesByType(symbols, kinds, data => {
      for (const p of groups.get(data.assetType + ':' + data.symbol) ?? []) {
        decisions.set(p.id, reconcile(p, data, getBusinessDate()));
      }
    }),
  ]);
  const errors = new Map(result.errorDetails?.map(e => [e.assetType + ':' + e.symbol, e.reason]));

  const valuation = forValuation(rates);
  const { accounts } = useAppStore.getState();
  const needed = new Set(positions.map(p => getPositionCurrency(p.symbol, p.assetType, p.currency,
    accounts.find(a => a.id === p.accountId)?.currency || 'CNY')));
  const missing = [...needed].filter(code => !validRate(rateOf(valuation, code)));
  const counts = { updated: 0, unchanged: 0, closed: 0, kept: 0, failed: 0 };
  const details: Detail[] = [];
  for (const [key, items] of groups) {
    for (const p of items) {
      const decision = decisions.get(p.id) ?? failure(errors.get(key) || '未取得报价，已保留原价');
      counts[decision.status]++;
      details.push({ ...decision, id: p.id, symbol: p.symbol, name: p.name,
        account: accounts.find(a => a.id === p.accountId)?.name || '未命名账户' });
    }
  }
  const parts = [formatBusinessDateTime(new Date()) + ' 核对行情 ' + details.length + ' 笔'];
  for (const status of Object.keys(counts) as Outcome[]) {
    if (counts[status]) parts.push(outcomeLabels[status] + ' ' + counts[status] + ' 笔');
  }
  if (missing.length) parts.push(missing.join('、') + ' 汇率暂缺');
  return { success: details.length - counts.failed, failed: counts.failed, counts, details, message: parts.join(' · ') };
}
