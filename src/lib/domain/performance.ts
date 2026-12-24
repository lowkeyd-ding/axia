import type { EconomicEvent, TradeEvent, ManualPositionOpeningEvent } from './events';
import { historicalValuationAt, type PriceObservation } from './priceObservation';
import type { Money } from './money';
import { createMoney } from './money';

export interface DataQualityIssue {
  code: 'missing_price' | 'missing_cashflow' | 'ambiguous_snapshot' | 'insufficient_history';
  message: string;
}

export interface DataQuality {
  complete: boolean;
  issues: DataQualityIssue[];
}

export interface PerformanceResult {
  netAssetChange: Money;
  unrealizedPnL: Money;
  realizedPnL: Money;
  cashFlowAdjustedReturn: number | null;
  dataQuality: DataQuality;
}

function sumExternalCashFlow(events: EconomicEvent[]): number {
  return events.reduce((sum, event) => {
    if (event.type === 'external_cash_in') return sum + (event as EconomicEvent & { amount: Money }).amount.amount;
    if (event.type === 'external_cash_out') return sum - (event as EconomicEvent & { amount: Money }).amount.amount;
    return sum;
  }, 0);
}

export function computeStrictPerformance(input: {
  openingValue: Money;
  closingValue: Money;
  events: EconomicEvent[];
  observations: PriceObservation[];
  asOfDate: string;
  currency?: Money['currency'];
}): PerformanceResult {
  const currency = input.currency || input.closingValue.currency || input.openingValue.currency;
  const events=input.events.filter(e=>e.status==='posted' && e.businessDate<=input.asOfDate)
    .sort((a,b)=>Date.parse(a.occurredAt)-Date.parse(b.occurredAt));
  const issues: DataQualityIssue[] = [];
  const mixed = input.openingValue.currency!==currency || input.closingValue.currency!==currency ||
    events.some(e=>('amount' in e && e.amount.currency!==currency) ||
      ('fees' in e && (e.fees.currency!==currency || e.price.currency!==currency)) ||
      ('avgCost' in e && e.avgCost.currency!==currency));
  if (mixed) issues.push({code:'missing_cashflow',message:'请先按发生日把金额统一折算为报告币种'});
  const externalCashFlow = mixed ? 0 : sumExternalCashFlow(events);
  const netAssetChange = createMoney(input.closingValue.amount - input.openingValue.amount, { currency });
  const books = new Map<string, {quantity:number; cost:number}[]>();
  let realizedPnL=0;
  for (const event of mixed ? [] : events) {
    if (!['manual_position_opening','buy','sell'].includes(event.type)) continue;
    const t=event as TradeEvent | ManualPositionOpeningEvent;
    const key=[t.accountId,t.assetType,t.symbol].join('|');
    const lots=books.get(key) ?? [];
    books.set(key,lots);
    let quantity=t.quantity.value;
    if (quantity<=0) continue;
    if ('avgCost' in t || t.type==='buy') {
      lots.push({quantity,cost:'avgCost' in t?t.avgCost.amount:t.price.amount+t.fees.amount/quantity});
      continue;
    }
    let cost=0;
    for (const lot of lots) {
      const n=Math.min(quantity,lot.quantity);
      cost+=n*lot.cost;
      quantity-=n;
      lot.quantity-=n;
    }
    if (quantity>1e-7) issues.push({code:'insufficient_history',message:t.symbol+' 缺少卖出对应的买入成本'});
    else realizedPnL+=t.price.amount*t.quantity.value-t.fees.amount-cost;
  }
  const unrealizedPnL = createMoney(netAssetChange.amount - externalCashFlow - realizedPnL, { currency });
  const valuation = historicalValuationAt('PORTFOLIO', input.asOfDate, input.observations);
  if (!valuation.complete) {
    issues.push({ code: 'missing_price', message: valuation.missingReason || '缺少价格观测' });
  }
  if (events.length === 0) {
    issues.push({ code: 'insufficient_history', message: '缺少事件历史' });
  }

  const hasEnoughBase = input.openingValue.amount > 0 || externalCashFlow !== 0 || events.length > 1;
  if (!hasEnoughBase) {
    issues.push({ code: 'missing_cashflow', message: '缺少足够现金流信息，无法严格计算回报' });
  }

  const denom = input.openingValue.amount + Math.max(externalCashFlow, 0);
  const cashFlowAdjustedReturn = !mixed && denom > 0 ? ((input.closingValue.amount - input.openingValue.amount - externalCashFlow) / denom) * 100 : null;

  return {
    netAssetChange,
    unrealizedPnL,
    realizedPnL: createMoney(realizedPnL, { currency }),
    cashFlowAdjustedReturn,
    dataQuality: {
      complete: issues.length === 0,
      issues,
    },
  };
}
