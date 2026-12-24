// Valuation rates (CNY per unit). Southbound settlement requires an explicit side.
import { getBusinessDate } from './businessDate';
import { fetchSinaForexRates } from '@/lib/forexApi';
import { fetchBocHkdSellRate } from '@/lib/bocRateClient';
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

export async function getFxRates(): Promise<FxRates> {
  const now = Date.now();
  if (cachedRates && now - cacheTimestamp < CACHE_DURATION && cachedRates.asOf === getBusinessDate()) return cachedRates;
  const [forex, bank] = await Promise.all([fetchSinaForexRates(), fetchBocHkdSellRate()]);
  const sources: Record<string, string> = {};
  const result = { ...emptyRates(), sources, asOf: getBusinessDate() };
  for (const r of forex) {
    if (r.code === 'HKD' || !Number.isFinite(r.rate) || r.rate <= 0) continue;
    Object.assign(result, { [r.code]: r.rate });
    sources[r.code] = '新浪外汇 ' + r.updateTime;
  }
  if (bank) {
    result.bocHkd = { ...bank, note: '中国银行现汇卖出价' };
    if (bank.reference && bank.date === result.asOf) {
      result.HKD = bank.reference;
      sources.HKD = '中行折算价 ' + (bank.publishedAt || bank.date);
    }
  }
  if (Number.isFinite(result.HKD)) {
    cachedRates = result;
    cacheTimestamp = now;
  }
  return result;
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
