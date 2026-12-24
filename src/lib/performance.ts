import type { Snapshot, Transfer } from '@/types';
import { ledgerDate, shiftDate } from './businessDate';
import { validRate } from './fx';
export { computeStrictPerformance } from '@/lib/domain/performance';
export { createMoney } from '@/lib/domain/money';
export type { DataQuality, DataQualityIssue, PerformanceResult } from '@/lib/domain/performance';

export interface CashFlowAdjustedPerformanceResult {
  cumulativeReturn: number;
  cumulativeReturnPercent: number | null;
  periods: number;
  isReliable: boolean;
}
export interface AdvancedPerformanceResult {
  twrPercent: number | null;
  xirrPercent: number | null;
  periods: number;
  complete: boolean;
  estimated: boolean;
  issues: string[];
}

type Flow = { date: string; amount: number; time: number };
const cutoff = (s: Snapshot) => Date.parse(s.asOf || s.date + 'T23:59:59.999+08:00');
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400000;
const clean = (n: number) => Math.abs(n) < 1e-8 ? 0 : n;

export function transferAmount(t: Transfer, snapshots: Snapshot[]) {
  const day = ledgerDate(t.createdAt);
  const rate = t.currency === 'CNY' ? 1 : t.fxToCny ??
    snapshots.find(s => s.date === day && s.dataQuality?.complete !== false)?.fxToCny?.[t.currency];
  return validRate(rate) ? t.amount * rate : NaN;
}

function prepare(snapshots: Snapshot[], transfers: Transfer[]) {
  const ordered = [...snapshots].sort((a,b) => a.date.localeCompare(b.date));
  const first = ordered[0], last = ordered.at(-1)!;
  const issues = new Set<string>();
  const flows: Flow[] = [];
  if (ordered.length < 2) issues.add('至少需要两个不同日期的资产快照');
  for (const [i,s] of ordered.entries()) {
    if (!Number.isFinite(s.totalValue) || s.dataQuality?.complete === false || !Number.isFinite(cutoff(s))) issues.add(s.date + ' 快照不完整');
    if (i && ordered[i-1].date === s.date) issues.add('同日快照重复，请核对');
  }
  if (ordered.length >= 2) for (const t of transfers) {
    const sign = Number(t.fromAccountId === 'external') - Number(t.toAccountId === 'external');
    if (!sign) continue;
    const time = Date.parse(t.createdAt);
    if (time <= cutoff(first) || time > cutoff(last)) continue;
    const amount = transferAmount(t,ordered) * sign;
    if (!Number.isFinite(amount) || !Number.isFinite(time)) {
      issues.add('请在账户页补齐 ' + ledgerDate(t.createdAt) + ' 的 ' + t.currency + ' 出入金汇率');
      continue;
    }
    flows.push({amount, date: ledgerDate(t.createdAt), time});
  }
  return {ordered,first,last,flows:flows.sort((a,b)=>a.time-b.time),issues:[...issues]};
}

type Period = ReturnType<typeof prepare>;
const net = (flows: Flow[]) => flows.reduce((n,f)=>n+f.amount,0);

// Link subperiods. Weight unobserved intra-period flows by days invested (Modified Dietz).
function linked(p: Period) {
  const points: number[] = [0];
  let growth = 1, cursor = 0, estimated = false;
  if (p.issues.length) return null;
  for (let i=1; i<p.ordered.length; i++) {
    const start = p.ordered[i-1], end = p.ordered[i];
    const duration = days(start.date, end.date);
    let flow = 0, base = start.totalValue;
    while (cursor < p.flows.length && p.flows[cursor].time <= cutoff(end)) {
      const f = p.flows[cursor++];
      flow += f.amount;
      const weight = days(f.date,end.date) / duration;
      if (weight !== 0) estimated = true;
      base += weight * f.amount;
    }
    if (duration <= 0 || base <= 0 || start.totalValue <= 0) return null;
    const factor = 1 + (end.totalValue - start.totalValue - flow) / base;
    if (!Number.isFinite(factor) || factor < -1e-10) return null;
    growth *= Math.max(0, factor);
    points.push(clean((growth - 1) * 100));
  }
  return {points,estimated};
}

export function returnSeries(snapshots: Snapshot[], transfers: Transfer[]) {
  return linked(prepare(snapshots,transfers))?.points;
}
export function computeTimeWeightedReturn(snapshots: Snapshot[], transfers: Transfer[]) {
  return returnSeries(snapshots,transfers)?.at(-1) ?? null;
}

// Compound on ACT/365 in log-rate space, merging cash flows on the same business date.
function irr(p: Period) {
  if (p.issues.length || p.first.totalValue <= 0) return null;
  const amounts = new Map([[p.first.date,-p.first.totalValue]]);
  for (const f of p.flows) amounts.set(f.date,(amounts.get(f.date) ?? 0) - f.amount);
  amounts.set(p.last.date,(amounts.get(p.last.date) ?? 0) + p.last.totalValue);
  const flows = [...amounts].filter(([,v])=>v!==0).map(([date,amount])=>({t:days(p.first.date,date)/365,amount}));
  if (flows.length < 2 || flows[0].amount >= 0 || flows.at(-1)!.amount <= 0) return null;
  const npv = (log: number) => flows.reduce((n,f)=>n+f.amount*Math.exp(-log*f.t),0);
  let low = -16, high = 16;
  if (!(npv(low)>0 && npv(high)<0)) return null;
  if (flows.some((f,i)=> i && f.amount<0 && flows[i-1].amount>0)) {
    // Reject detectable multiple roots rather than arbitrarily selecting a yield.
    let changes = 0, prev = 1;
    for (let i=-1600;i<=1600;i++) {
      const sign = Math.sign(npv(i/100));
      if (sign && sign !== prev) { changes++; prev = sign; }
    }
    if (changes !== 1) return null;
  }
  for (let i=0;i<100;i++) {
    const mid = (low+high)/2;
    if (npv(mid)>0) low=mid;
    else high=mid;
  }
  return clean(Math.expm1((low+high)/2)*100);
}

export function computeXirr(snapshots: Snapshot[], transfers: Transfer[]) {
  return irr(prepare(snapshots,transfers));
}

export function computeAdvancedPerformance(snapshots: Snapshot[], transfers: Transfer[]): AdvancedPerformanceResult {
  const p = prepare(snapshots,transfers);
  const chain = linked(p);
  const twrPercent = chain?.points.at(-1) ?? null, xirrPercent = irr(p);
  const issues = [...p.issues];
  if (!p.issues.length && twrPercent === null) issues.push('期初净值或分段估值不足，无法计算 TWR');
  if (!p.issues.length && xirrPercent === null) issues.push('现金流无可确认的唯一年化解');
  return {twrPercent, xirrPercent, estimated: chain?.estimated ?? false, periods:Math.max(0,snapshots.length-1),complete:!issues.length,issues};
}

export function computeCashFlowAdjustedPerformance(snapshots: Snapshot[], transfers: Transfer[]): CashFlowAdjustedPerformanceResult | null {
  const p = prepare(snapshots,transfers);
  if (p.issues.length) return null;
  const amount = net(p.flows);
  const cumulativeReturn = clean(p.last.totalValue - p.first.totalValue - amount);
  const base = p.first.totalValue + Math.max(0,amount);
  return { cumulativeReturn, cumulativeReturnPercent: base>0 ? cumulativeReturn/base*100 : null, periods:snapshots.length-1,isReliable:true };
}

export function computeDailyMovement(snapshots: Snapshot[], transfers: Transfer[]) {
  const pair = [...snapshots].sort((a,b)=>a.date.localeCompare(b.date)).slice(-2);
  if (pair.length < 2 || shiftDate(pair[0].date,1) !== pair[1].date) return null;
  const result = computeCashFlowAdjustedPerformance(pair,transfers);
  return result ? {change:result.cumulativeReturn, changePercent:result.cumulativeReturnPercent} : null;
}

// Translation of opening foreign exposure. Price effects are valued at closing FX.
export function openingFxEffect(snapshots: Snapshot[]) {
  const sorted = [...snapshots].sort((a,b)=>a.date.localeCompare(b.date));
  if (sorted.length < 2 || sorted.some(s=>s.dataQuality?.complete === false)) return null;
  const first=sorted[0], last=sorted.at(-1)!;
  if (!first.exposure) return null;
  let effect=0;
  for (const [code,units] of Object.entries(first.exposure)) {
    if (code==='CNY' || !units) continue;
    const a=first.fxToCny?.[code], b=last.fxToCny?.[code];
    if (!validRate(a) || !validRate(b)) return null;
    effect+=units*(b-a);
  }
  return effect;
}
