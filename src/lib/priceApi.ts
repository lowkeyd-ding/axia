/**
 * Client-side Price API
 * Only accept usable quotes for the requested instrument.
 */

import { observationMs } from './hkQuoteTime';
import { stockCode, isListedFund } from './stockCode';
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
  dataTier?: 'realtime' | 'delayed' | 'estimate' | 'confirmed' | 'cached' | 'stale';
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
export function quoteCode(symbol: string, kind: 'stock' | 'fund') {
  if (kind === 'stock') return stockCode(symbol);
  const code = symbol.trim().toUpperCase().replace(/\.OF$/, '');
  const listed = stockCode(code);
  return isListedFund(listed) ? listed : code;
}

export async function refreshPricesByType(
  symbols: string[],
  assetTypes: ('stock' | 'fund')[],
  onQuote?: (quote: PriceData) => void,
): Promise<RefreshPricesResult> {
  const prices: PriceData[] = [];
  const errorDetails: RefreshPriceError[] = [];
  const stocks = new Set<string>();
  const listed = new Map<string, Set<'stock' | 'fund'>>();
  const jobs: Promise<void>[] = [];

  async function request(codes: string[], assetType: 'stock' | 'fund', retry = true) {
    const endpoint = assetType === 'fund' ? 'fund-price' : 'price';
    let rows: PriceData[] = [];
    let problem = '';
    let retryable = false;
    try {
      const response = await fetch('/api/' + endpoint + '?symbols=' + codes.map(encodeURIComponent).join(','), {
        cache: 'no-store', signal: AbortSignal.timeout(12000),
      });
      if (response.ok) {
        const data = await response.json();
        if (Array.isArray(data.prices)) rows = data.prices;
        else problem = '报价响应格式异常';
      } else {
        problem = '行情服务返回 HTTP ' + response.status;
        retryable = response.status >= 500;
      }
    } catch (error) {
      problem = error instanceof Error && error.name === 'TimeoutError' ? '行情请求超时' : '行情连接异常';
      retryable = true;
    }
    // Isolate a failed batch once, so one slow response cannot hide eight quotes.
    if (retry && retryable && codes.length > 1) {
      const mid = Math.ceil(codes.length / 2);
      await Promise.all([request(codes.slice(0, mid), assetType, false), request(codes.slice(mid), assetType, false)]);
      return;
    }
    for (const code of codes) {
      const row = rows.find(q => typeof q?.symbol === 'string' && quoteCode(q.symbol, assetType) === code &&
        Number.isFinite(q.price) && q.price > 0 && q.valid !== false && q.source !== 'manual' &&
        q.dataTier !== 'stale' && !(assetType === 'stock' && q.source === 'fund'));
      const kinds = listed.get(code) ?? [assetType];
      for (const kind of kinds) {
        if (row) {
          const quote = { ...row, symbol: code, assetType: kind };
          prices.push(quote);
          onQuote?.(quote);
        } else {
          const reason = problem || (isListedFund(code) ? '场内行情暂不可用' :
            assetType === 'fund' ? '未取得可用净值' : '未取得有效报价');
          errorDetails.push({ symbol: code, assetType: kind, reason: reason + '，已保留原价' });
        }
      }
    }
  }

  symbols.forEach((symbol, i) => {
    const kind = assetTypes[i] ?? 'stock';
    const code = quoteCode(symbol, kind);
    if (isListedFund(code)) {
      if (!listed.has(code)) listed.set(code, new Set());
      listed.get(code)!.add(kind);
    } else if (kind === 'stock' && /^\d{5,6}$/.test(code)) stocks.add(code);
    else if (kind === 'stock' ? !/^[A-Z]{1,5}$/.test(code) : !/^\d{6}$/.test(code)) {
      errorDetails.push({ symbol: code, assetType: kind, reason: '代码暂不支持，已保留原价' });
    } else jobs.push(request([code], kind));
  });
  const funds = [...listed.keys()];
  for (let i = 0; i < funds.length; i += 8) jobs.push(request(funds.slice(i, i + 8), 'fund'));
  const codes = [...stocks];
  for (let i = 0; i < codes.length; i += 8) jobs.push(request(codes.slice(i, i + 8), 'stock'));
  await Promise.all(jobs);
  return {
    success: !errorDetails.length, prices, errorDetails,
    errors: errorDetails.map(({symbol, reason}) => symbol + ': ' + reason),
  };
}

export function quoteDay(q:PriceData) {
  const value=(q.observedAt || q.timestamp || '').replaceAll('/','-');
  return (/^\d{4}-\d{2}-\d{2} /.test(value) ? ledgerDate(value.slice(0,10)) : ledgerDate(value)) || getBusinessDate();
}

export function quoteMeta(q:PriceData) {
  const source=q.sourceLabel || (q.source==='fund'?'基金净值':'股票行情');
  const tier=q.dataTier || 'realtime';
  const spot=tier==='realtime' || tier==='delayed';
  const previous=spot && quoteDay(q)<getBusinessDate();
  const delayed=spot && /^\d{5}$/.test(q.symbol) &&
    Date.now()-observationMs(q.observedAt || q.timestamp || '')>=60000;
  return {
    source:previous ? source+' · 上次行情' : source,
    timestamp:q.observedAt || q.timestamp || new Date().toISOString(),
    tier:previous ? 'cached' as const : delayed ? 'delayed' as const : tier,
  };
}
