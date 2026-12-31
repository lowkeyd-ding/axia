import { shiftDate } from './businessDate';

export type HistoryKind = 'stock' | 'fund' | 'fx';
export type Close = {date:string;close:number};
export type Series = {
  symbol:string; kind:HistoryKind; currency:string; source:string; points:Close[]; error?:string;
};
export type MarketHistory = Record<string,Series>;
export const historyKey = (kind:string,symbol:string) => kind + ':' + symbol.trim().toUpperCase();
export const isDay = (value:string) => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
export const validClose = (p:Close) => p && isDay(p.date) && Number.isFinite(p.close) && p.close>0;

export function periodEnds(today:string) {
  return [shiftDate(today,-1),shiftDate(today.slice(0,7)+'-01',-1),shiftDate(today.slice(0,4)+'-01-01',-1)];
}

// On Dec 31 of a leap year the annual cutoff is 366 days back.
export function historyStart(today:string) {
  const rolling=shiftDate(today,-365);
  const annual=periodEnds(today)[2];
  return rolling<annual ? rolling : annual;
}

// Only verified daily series may bridge a market holiday. Retain the actual observation date.
export function closeAt(series:Series | undefined, day:string) {
  if (!series || !isDay(day)) return;
  const min=shiftDate(day,-14);
  return series.points.find(p=>p.date<=day && p.date>=min && validClose(p));
}

export function normalizePoints(points:Close[],start:string,end:string) {
  const rows=new Map<string,Close>();
  for (const p of points) if (validClose(p) && p.date>=start && p.date<=end) rows.set(p.date,{date:p.date,close:p.close});
  return [...rows.values()].sort((a,b)=>b.date.localeCompare(a.date));
}

export function historyRate(history:MarketHistory,code:string,day:string) {
  return code==='CNY'?1:closeAt(history[historyKey('fx',code)],day)?.close;
}
