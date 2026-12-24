/**
 * Client-side Price API
 * Only accept usable quotes for the requested instrument.
 */

import { getBusinessDate, ledgerDate } from './businessDate';

export interface PriceData {
  symbol: string;
  name?: string;
  assetType?: 'stock' | 'fund';
  price: number;
  change: number;
  changePercent: number;
  prevClose?: number;
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
  timestamp: string;
  source: 'realtime' | 'fund' | 'manual';
  dataTier?: 'realtime' | 'estimate' | 'confirmed' | 'cached' | 'stale';
  sourceLabel?: string;
  observedAt?: string;
  fetchedAt?: string;
  isClosingPrice?: boolean;
  valid?: boolean;
  errorMessage?: string;
}

interface RefreshPriceError {
  symbol: string;
  assetType?: 'stock' | 'fund';
  reason: string;
}

interface RefreshPricesResult {
  success: boolean;
  prices?: PriceData[];
  errors?: string[];
  errorDetails?: RefreshPriceError[];
}


/**
 * Get price for a single symbol
 */
export async function getPrice(
  symbol: string,
  assetType?: 'stock' | 'fund'
): Promise<PriceData | null> {
  const result = await refreshPricesByType([symbol], [assetType ?? 'stock']);
  return result.prices?.[0] ?? null;
}

/**
 * Batch refresh prices by asset type
 */
export async function refreshPricesByType(
  symbols: string[],
  assetTypes: ('stock' | 'fund')[]
): Promise<RefreshPricesResult> {
  if (symbols.length === 0) {
    return { success: true, prices: [] };
  }

  const quotes = await Promise.all(symbols.map((symbol, i) => fetchSymbol(symbol, assetTypes[i])));
  const prices: PriceData[] = [];
  const errorDetails: RefreshPriceError[] = [];
  quotes.forEach((result, index) => {
    const assetType = assetTypes[index];
    if (result && Number.isFinite(result.price) && result.price > 0 &&
        result.valid !== false && result.source !== 'manual' && result.dataTier !== 'stale') {
      prices.push({ ...result, assetType });
    } else {
      errorDetails.push({ symbol: symbols[index], assetType, reason: '行情暂不可用，已保留原价' });
    }
  });
  return {
    success: !errorDetails.length, prices, errorDetails,
    errors: errorDetails.map(({symbol, reason}) => symbol + ': ' + reason),
  };
}

async function fetchSymbol(symbol: string, assetType?: 'stock' | 'fund'): Promise<PriceData | null> {
  const code = symbol.trim().toUpperCase().replace(/\.OF$/, '');
  const endpoint = assetType === 'fund' ? 'fund-price' : 'price';
  try {
    const response = await fetch(`/api/${endpoint}?symbols=${encodeURIComponent(code)}`);
    if (!response.ok) return null;
    const { prices } = await response.json() as { prices?: PriceData[] };
    const quote = prices?.find(p => p.symbol.toUpperCase().replace(/\.OF$/, '') === code);
    return quote ? { ...quote, symbol: code } : null;
  } catch {
    return null;
  }
}

export function quoteDay(q:PriceData) {
  const value=(q.observedAt || q.timestamp || '').replaceAll('/','-');
  return (/^\d{4}-\d{2}-\d{2} /.test(value) ? ledgerDate(value.slice(0,10)) : ledgerDate(value)) || getBusinessDate();
}

export function quoteMeta(q:PriceData) {
  const source=q.sourceLabel || (q.source==='fund'?'基金净值':'股票行情');
  const tier=q.dataTier || 'realtime';
  const previous=tier==='realtime' && quoteDay(q)<getBusinessDate();
  return {
    source:previous ? source+' · 上次行情' : source,
    timestamp:q.observedAt || q.timestamp || new Date().toISOString(),
    tier:previous ? 'cached' as const : tier,
  };
}
