import { useAppStore } from './store';
import { formatBusinessDateTime } from './businessDate';
import { getPositionCurrency, forValuation, rateOf, validRate } from './fx';
import { refreshFxRates } from './hooks/useFxRates';
import { quoteCode, quoteDay, quoteMeta, refreshPricesByType, type PriceData } from './priceApi';
import type { Position } from '@/types';

function observedTime(value: string) {
  return /^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)?$/.test(value)
    ? value.replace(' ', 'T') + '+08:00' : value;
}

export function applyQuote(position: Position, data: PriceData) {
  const state = useAppStore.getState();
  const { id, symbol, assetType, accountId } = position;
  const live = state.positions.find(p => p.id === id);
  if (!live || live.symbol !== symbol || live.accountId !== accountId || live.assetType !== assetType ||
      (assetType !== 'stock' && assetType !== 'fund') || data.assetType !== assetType ||
      data.symbol !== quoteCode(symbol, assetType) || !Number.isFinite(data.price) || data.price <= 0) return false;
  const quote = quoteMeta(data);
  quote.timestamp = observedTime(quote.timestamp);
  const old = live.quote;
  if (old && old.tier !== 'manual' && !old.source.includes('获取时间') &&
      Date.parse(observedTime(old.timestamp)) > Date.parse(quote.timestamp)) return false;
  if (old?.tier === 'manual' && old.timestamp !== position.quote?.timestamp) return false;
  if (old?.timestamp === quote.timestamp && old.source === quote.source && old.tier === quote.tier &&
      live.currentPrice === data.price) return true;
  const currency = state.accounts.find(a => a.id === accountId)?.currency || 'CNY';
  if (!state.updatePosition(id, { currentPrice: data.price, quote }).success) return false;
  state.addPriceSnapshot({
    symbol, assetType, date: quoteDay(data), price: data.price,
    currency: getPositionCurrency(symbol, assetType, position.currency, currency),
    source: data.source, dataTier: quote.tier,
  });
  return true;
}

export async function refreshHoldings(positions: Position[]) {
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

  const updated = new Set<string>();
  const [rates] = await Promise.all([
    refreshFxRates(),
    refreshPricesByType(symbols, kinds, data => {
      for (const p of groups.get(data.assetType + ':' + data.symbol) ?? []) {
        if (applyQuote(p, data)) updated.add(p.id);
      }
    }),
  ]);

  const valuation = forValuation(rates);
  const { accounts } = useAppStore.getState();
  const needed = new Set(positions.map(p => getPositionCurrency(p.symbol, p.assetType, p.currency,
    accounts.find(a => a.id === p.accountId)?.currency || 'CNY')));
  const missing = [...needed].filter(code => !validRate(rateOf(valuation, code)));
  const kept = [...groups.values()].flat().filter(p => !updated.has(p.id));
  const parts = [formatBusinessDateTime(new Date()) + ' 核对行情 ' + updated.size + ' 笔'];
  if (kept.length) parts.push('未取得更新报价，保留原价 ' + kept.length + ' 笔（' +
    kept.slice(0, 4).map(p => p.symbol).join('、') + (kept.length > 4 ? '等' : '') + '）');
  if (missing.length) parts.push(missing.join('、') + ' 汇率暂缺');
  return { success: updated.size, failed: kept.length, message: parts.join(' · ') };
}
