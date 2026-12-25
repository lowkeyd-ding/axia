// Valuation rates (CNY per unit). Southbound settlement requires an explicit side.
import { getBusinessDate, shiftDate } from './businessDate';
import { fetchSinaForexRates } from '@/lib/forexApi';
import { fetchBocRates } from '@/lib/bocRateClient';
import { normalizeCurrency } from '@/lib/domain/currency';

// 港股通结算汇率结构
export interface HkexSettlementRates {
  date: string; // 交易日 YYYY-MM-DD
  bid: number;  // 买入结算汇兑比率（HKD → CNY）
  ask: number;  // 卖出结算汇兑比率（HKD → CNY）
}

/**
 * 汇率数据结构（支持买卖双价）
 */
export interface FxRates {
  // 基础汇率：1 单位外币对应的人民币估值
  HKD: number;
  USD: number;
  EUR: number;
  JPY: number;
  GBP: number;

  asOf?: string;
  // Older observations are allowed for indicative display only.
  references?: Partial<Record<ForeignCode, { rate: number; source: string; date: string }>>;
  sources?: Record<string, string>;
  bocHkd?: {
    date: string;
    rate: number;
    source: string;
    note: string;
    publishedAt?: string;
    reference?: number;
  };

  // 港股通结算汇率（CNY 账户持港股时使用）
  hkex?: HkexSettlementRates;
}

// 缓存
let cachedRates: FxRates | null = null;
let cacheTimestamp = 0;
const CACHE_DURATION = 5 * 60 * 1000; // 5 min

export const emptyRates = (): FxRates => ({
  HKD: NaN, USD: NaN, EUR: NaN, JPY: NaN, GBP: NaN, sources: {},
});

const currencies = ['HKD', 'USD', 'EUR', 'JPY', 'GBP'] as const;
type ForeignCode = typeof currencies[number];

function recent(day: string, today: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= today && day >= shiftDate(today, -5)
    && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
}

async function dailyReferences(today: string): Promise<FxRates['references']> {
  try {
    const res = await fetch('https://api.frankfurter.dev/v1/latest?base=CNY&symbols=HKD,USD,EUR,JPY,GBP', {
      cache: 'no-store', signal: AbortSignal.timeout(2800),
    });
    if (!res.ok) return;
    const { base, date, rates, amount } = await res.json();
    if (base !== 'CNY' || amount !== 1 || !recent(date, today)) return;
    const refs: FxRates['references'] = {};
    for (const code of currencies) {
      if (validRate(rates?.[code])) refs[code] = { rate: 1 / rates[code], date, source: 'Frankfurter' };
    }
    return refs;
  } catch {
    return;
  }
}

// Never pass the display-only fallback to trades, cash flows or snapshot locking.
export function forValuation(rates: FxRates, today = getBusinessDate()): FxRates {
  const result = { ...rates, sources: { ...rates.sources } };
  for (const code of currencies) {
    const ref = rates.references?.[code];
    if (!validRate(result[code]) && ref && validRate(ref.rate) && recent(ref.date, today)) {
      result[code] = ref.rate;
      result.sources[code] = ref.source + ' 参考估值 ' + ref.date;
    }
  }
  return result;
}

export function retainToday(next: FxRates, previous?: FxRates | null, today = getBusinessDate()): FxRates {
  const current = next.asOf === today ? next : { ...emptyRates(), asOf: today };
  const result = { ...current, sources: { ...current.sources }, references: { ...current.references } };
  if (previous?.asOf === today) {
    for (const code of currencies) {
      if (!validRate(result[code]) && validRate(previous[code])) {
        result[code] = previous[code];
        result.sources[code] = (previous.sources?.[code] || today).replace(/ · 当日缓存$/, '') + ' · 当日缓存';
      }
      const ref = previous.references?.[code];
      if (ref && ref.date > (result.references[code]?.date || '')) result.references[code] = ref;
    }
  }
  return result;
}

export async function getFxRates(): Promise<FxRates> {
  const now = Date.now();
  const today = getBusinessDate();
  if (cachedRates && now - cacheTimestamp < CACHE_DURATION && cachedRates.asOf === today) return cachedRates;

  const [forex, bank] = await Promise.all([fetchSinaForexRates(), fetchBocRates()]);
  const sources: Record<string, string> = {};
  const references: NonNullable<FxRates['references']> = {};
  const result: FxRates = { ...emptyRates(), sources, references, asOf: today };
  for (const r of forex) {
    // Only same-day quotes may enter the ledger. HKD remains BOC-only.
    // Older quotes can feed display estimates, never transaction or snapshot rates.
    if (r.code === 'HKD' || r.date !== today || !validRate(r.rate)) continue;
    Object.assign(result, { [r.code]: r.rate });
    sources[r.code] = '新浪外汇 ' + r.updateTime;
  }
  if (bank.HKD) result.bocHkd = { ...bank.HKD, note: '中国银行现汇卖出价' };
  for (const code of currencies) {
    const row = bank[code];
    if (validRate(result[code]) || !row || !validRate(row.reference)) continue;
    if (row.date === today) {
      result[code] = row.reference;
      sources[code] = '中行折算价 ' + (row.publishedAt || row.date);
    } else if (recent(row.date, today)) {
      references[code] = { rate: row.reference, date: row.date, source: '中行折算价' };
    }
  }
  const complete = currencies.every(code => validRate(result[code]));
  if (!complete) {
    const daily = await dailyReferences(today);
    for (const code of currencies) {
      const ref = daily?.[code];
      if (ref && !validRate(result[code]) && ref.date > (references[code]?.date || '')) references[code] = ref;
    }
  }
  cachedRates = retainToday(result, cachedRates);
  cacheTimestamp = complete ? now : 0;
  return cachedRates;
}

export function validRate(rate: unknown): rate is number {
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0;
}

export function rateOf(rates: FxRates, currency: string) {
  const code = normalizeCurrency(currency);
  if (code === 'CNY') return 1;
  const rate = rates[code as keyof FxRates];
  return validRate(rate) ? rate : NaN;
}

export function settlementRate(pair: HkexSettlementRates, side: 'buy' | 'sell') {
  const rate = side === 'buy' ? pair.ask : pair.bid;
  return validRate(rate) ? rate : NaN;
}

export function needsConversion(posCurrency: string, acctCurrency: string): boolean {
  return posCurrency !== acctCurrency;
}

/**
 * 判断是否港股通场景（CNY 账户 + HKD 持仓）
 */
export function isHkexScenario(posCurrency: string, acctCurrency: string): boolean {
  return posCurrency === 'HKD' && acctCurrency === 'CNY';
}

export function convertToAccountCNY(value: number, from: string, to: string, rates: FxRates): number {
  if (value === 0 || normalizeCurrency(from) === normalizeCurrency(to)) return value;
  return value * rateOf(rates, from) / rateOf(rates, to);
}

/**
 * 获取某个持仓的币种（优先持仓自己的币种，其次账户币种）
 */
export function getEffectiveCurrency(
  posCurrency: string | undefined,
  acctCurrency: string,
  symbol?: string,
  assetType?: string
): string {
  // Listed foreign equities keep their market currency even when legacy records stored the account currency.
  if (symbol && assetType === 'stock') {
    const inferred = inferCurrencyFromSymbol(symbol);
    if (inferred !== 'CNY') return inferred;
  }
  return posCurrency || acctCurrency;
}

/**
 * 根据股票代码推断币种（辅助函数）
 */
export function inferCurrencyFromSymbol(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  // Hong Kong listed shares use five-digit numeric codes, including leading zeroes.
  if (/^(?:\d{1,5}|\d{1,5}\.HK|HK\d{1,5})$/.test(upper)) return 'HKD';
  // US listed shares use alphabetic tickers.
  if (/^[A-Z][A-Z0-9.]{0,9}$/.test(upper) && upper.length <= 5) return 'USD';
  // Mainland A-shares and mainland funds use CNY.
  return 'CNY';
}

export function getPositionCurrency(
  symbol: string,
  assetType: string | undefined,
  storedCurrency: string | undefined,
  accountCurrency: string
): string {
  if (assetType === 'stock') {
    return inferCurrencyFromSymbol(symbol);
  }
  return storedCurrency || accountCurrency;
}
