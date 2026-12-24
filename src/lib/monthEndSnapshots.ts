import type { Account, Position, Snapshot, Trade, Transfer, PositionValue, CashAdjustment } from '@/types';
import { getPositionCurrency, rateOf, type FxRates } from './fx';
import { getBusinessDate, ledgerDate } from './businessDate';
import { cashDelta, costAtDate, historicRate, historicalPrice, holdingsIncludingClosed, quantityAtDate, signedAdjustment, type Quote } from './returnEngine';

export interface MonthEndSnapshotInput {
  date: string;
  accounts: Account[];
  positions: Position[];
  trades: Trade[];
  transfers: Transfer[];
  fxRates: FxRates;
  priceSnapshots: Quote[];
  cashAdjustments?: CashAdjustment[];
  historicalFx?: Record<string,number>;
  snapshots?: Snapshot[];
}

export interface MonthEndSnapshotResult {
  date: string;
  totalValue: number;
  cash: number;
  investments: number;
  exposure: Record<string,number>;
  fxToCny: Record<string,number>;
  dailyChange: number;
  dailyChangePercent: number;
  totalChange: number;
  totalChangePercent: number;
  allocations: Snapshot['allocations'];
  accountValues: Snapshot['accountValues'];
  positionValues: PositionValue[];
  dataQuality: { complete: boolean; issues: string[] };
}

function getMonthEndDate(date: string): string {
  const start = new Date(`${date.slice(0, 7)}-01T00:00:00.000Z`);
  const nextMonth = new Date(start);
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  nextMonth.setUTCDate(0);
  return nextMonth.toISOString().slice(0, 10);
}

function cashAtDate(account: Account, day: string, input: MonthEndSnapshotInput) {
  let balance = account.balance;
  for (const t of input.trades) if (!t.inKind && t.accountId===account.id && ledgerDate(t.executedAt)>day) balance-=cashDelta(t);
  for (const t of input.transfers) {
    if (t.inKind || ledgerDate(t.createdAt)<=day) continue;
    if (t.fromAccountId===account.id) balance+=t.amount;
    if (t.toAccountId===account.id) balance-=t.amount;
  }
  for (const a of input.cashAdjustments ?? []) if (a.accountId===account.id && ledgerDate(a.occurredAt)>day) balance-=signedAdjustment(a);
  return Math.round(balance*100)/100;
}

export function buildSnapshotAtDate(input: MonthEndSnapshotInput): MonthEndSnapshotResult | null {
  const day = input.date.slice(0,10);
  const issues=new Set<string>();
  const exposure: Record<string,number>={};
  const rates: Record<string,number>={CNY:1};
  const holdings=holdingsIncludingClosed(input.positions,input.trades);
  const positionValues:PositionValue[]=[];
  const allocationMap=new Map<Position['assetType'],number>();
  function convert(amount:number,code:string) {
    if (!amount) return 0;
    const rate=historicRate(code,day,input.snapshots ?? [], input.historicalFx?.[code] ??
      (input.fxRates.asOf===day ? rateOf(input.fxRates,code) : undefined));
    if (!Number.isFinite(rate)) {
      issues.add(day+' 缺少 '+code+' 历史汇率');
      return 0;
    }
    rates[code]=rate;
    exposure[code]=(exposure[code]||0)+amount;
    return amount*rate;
  }
  const accountValues=input.accounts.map(account=>{
    const code=account.currency || 'CNY';
    const balance=cashAtDate(account,day,input);
    if (!Number.isFinite(balance) || balance<0) issues.add(account.name+' 历史余额异常');
    if (account.createdAt && ledgerDate(account.createdAt)>day && balance!==0) issues.add(account.name+' 缺少开户前的余额依据');
    const cash=convert(balance,code);
    let investments=0;
    for (const p of holdings.filter(h=>h.accountId===account.id)) {
      const quantity=quantityAtDate(p,input.trades,day);
      if (quantity===0) continue;
      if (!Number.isFinite(quantity) || quantity<0) {issues.add(p.symbol+' 缺少期初头寸');continue;}
      const q=historicalPrice(p,day,input.priceSnapshots);
      if (!q) { issues.add(p.symbol+' 缺少有效历史价格'); continue; }
      const currency=getPositionCurrency(p.symbol,p.assetType,p.currency,code);
      if (q.currency!==currency) {issues.add(p.symbol+' 行情币种不匹配');continue;}
      const avgCost=costAtDate(p,input.trades,day);
      if (!Number.isFinite(avgCost)) {issues.add(p.symbol+' 缺少买入批次');continue;}
      const value=convert(q.price*quantity,currency);
      const cost=avgCost*quantity*(rates[currency] ?? 0);
      investments+=value;
      allocationMap.set(p.assetType,(allocationMap.get(p.assetType)||0)+value);
      positionValues.push({positionId:p.id,symbol:p.symbol,name:p.name,assetType:p.assetType,
        quantity,avgCost,currentPrice:q.price,value,pnl:value-cost,pnlPercent:cost>0?(value/cost-1)*100:0});
    }
    return {accountId:account.id,accountName:account.name,currency:code,value:cash+investments,cash,investments};
  });
  const cash=accountValues.reduce((n,a)=>n+a.cash,0);
  const investments=accountValues.reduce((n,a)=>n+a.investments,0);
  const totalValue=cash+investments;
  const allocations=[...allocationMap].map(([type,value])=>({type,value,percentage:investments?value/investments*100:0}));
  const earlier=(input.snapshots ?? []).filter(s=>s.date<day).sort((a,b)=>a.date.localeCompare(b.date));
  const previous=earlier.at(-1),first=earlier[0];
  return {date:day, totalValue, cash, investments, allocations, accountValues, positionValues,
    exposure,fxToCny:rates,
    dailyChange:previous?totalValue-previous.totalValue:0,
    dailyChangePercent:previous?.totalValue?(totalValue/previous.totalValue-1)*100:0,
    totalChange:first?totalValue-first.totalValue:0,
    totalChangePercent:first?.totalValue?(totalValue/first.totalValue-1)*100:0,
    dataQuality:{complete:!issues.size,issues:[...issues]}};
}

export function buildMonthEndSnapshot(input: MonthEndSnapshotInput): MonthEndSnapshotResult | null {
  return buildSnapshotAtDate({ ...input, date: getMonthEndDate(input.date) });
}

export function listMonthEndDates(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  const start = new Date(`${startDate.slice(0, 7)}-01T00:00:00.000Z`);
  const end = new Date(`${endDate.slice(0, 7)}-01T00:00:00.000Z`);

  const cursor = new Date(start);
  while (cursor <= end) {
    const monthEnd = getMonthEndDate(cursor.toISOString().slice(0, 10));
    if (monthEnd >= startDate && monthEnd <= endDate) dates.push(monthEnd);
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }

  return Array.from(new Set(dates));
}

export function buildMissingMonthEndSnapshots(input: MonthEndSnapshotInput): Snapshot[] {
  return unrecordedMonthEnds(input.positions, input.snapshots ?? [], input.date)
    .map((date) => {
      const result = buildMonthEndSnapshot({ ...input, date });
      if (!result?.dataQuality.complete) return null;
      return {
        id: `${date}-month-end-auto`,
        date: result.date,
        exposure: result.exposure, fxToCny: result.fxToCny,
        totalValue: result.totalValue,
        cash: result.cash,
        investments: result.investments,
        dailyChange: result.dailyChange,
        dailyChangePercent: result.dailyChangePercent,
        totalChange: result.totalChange,
        totalChangePercent: result.totalChangePercent,
        allocations: result.allocations,
        accountValues: result.accountValues,
        positionValues: result.positionValues,
        dataQuality: result.dataQuality,
        note: '月末自动补全快照',
        createdAt: new Date().toISOString(),
      } as Snapshot;
    })
    .filter((item): item is Snapshot => item != null);
}

// Month-end coverage is optional. A saved mid-month valuation remains valid.
export function unrecordedMonthEnds(
  positions: Pick<Position, 'buyDate' | 'createdAt'>[],
  snapshots: Pick<Snapshot, 'date'>[],
  today = getBusinessDate(),
) {
  if (!positions.length) return [];
  const start = positions.reduce((earliest, position) => {
    const day = (position.buyDate || position.createdAt).slice(0, 10);
    return day < earliest ? day : earliest;
  }, today);
  const recorded = new Set(snapshots.map(s => s.date));
  return listMonthEndDates(start, today).filter(day => !recorded.has(day));
}
