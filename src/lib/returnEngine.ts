import type { Trade, Position, PriceSnapshot, CashAdjustment, Snapshot } from '@/types';
import { ledgerDate, shiftDate } from './businessDate';
import { purchaseCost } from './tradeFees';
import { validRate } from './fx';

export type Quote = Pick<PriceSnapshot,'symbol'|'date'|'price'|'currency'> & {assetType?: string; dataTier?: string; source?: string};
type Holding = Pick<Position,'accountId'|'symbol'|'quantity'|'buyDate'> & { assetType: string };
type Execution = Pick<Trade,'accountId'|'symbol'|'type'|'quantity'|'executedAt'> & {assetType: string};

export function instrumentKey(p: Pick<Holding,'accountId'|'assetType'|'symbol'>) {
  return [p.accountId,p.assetType,p.symbol.toUpperCase()].join('|');
}

export function quantityAtDate(position: Holding, trades: Execution[], date: string, dayOf = ledgerDate): number {
  // Reverse future executions from actual shares. The residual is a manual opening lot.
  let prior = 0, opening = position.quantity;
  for (const t of trades) {
    if (instrumentKey(t) !== instrumentKey(position)) continue;
    const signed = t.type==='buy' ? t.quantity : -t.quantity;
    opening -= signed;
    if (dayOf(t.executedAt) <= date) prior += signed;
  }
  if (Math.abs(opening) < 1e-7) opening = 0;
  if (opening < 0 || (opening && !position.buyDate)) return NaN;
  return Math.round((prior + (position.buyDate && dayOf(position.buyDate)<=date ? opening : 0))*1e6)/1e6;
}

// A symbol identifies a quote, not a position. Keep each row (including closed
// lots) and assign every execution once, also when reversing cash movements.
export function holdingGroups(positions: Position[], trades: Trade[]) {
  type Group = {position:Position; rows:Trade[]; ambiguous:boolean};
  const groups:Group[]=[];
  const index=new Map<string,Map<string,Group>>();
  function add(position:Position) {
    const key=instrumentKey(position);
    const group:Group={position,rows:[],ambiguous:false};
    groups.push(group);
    if (!index.has(key)) index.set(key,new Map());
    index.get(key)!.set(position.id,group);
    return group;
  }
  for (const p of positions) add(p);
  function closed(t:Trade) {
    return add({id:t.positionId || instrumentKey(t), name:t.name, symbol:t.symbol,
      accountId:t.accountId, assetType:t.assetType, currentPrice:0, quantity:0,
      avgCost:0, createdAt:t.createdAt, updatedAt:t.createdAt});
  }
  // Resolve linked trades first, so the outcome of legacy matching is order independent.
  for (const t of trades) {
    const key=instrumentKey(t);
    if (t.positionId && !index.get(key)?.has(t.positionId)) closed(t);
  }
  for (const t of trades) {
    const key=instrumentKey(t);
    const candidates=index.get(key);
    if (!candidates) {
      closed(t).rows.push(t);
    } else if (t.positionId) {
      candidates.get(t.positionId)!.rows.push(t);
    } else {
      if (candidates.size>1) for (const g of candidates.values()) g.ambiguous=true;
      // For ambiguous groups this is only used to neutralize cash, never to value a position.
      candidates.values().next().value!.rows.push(t);
    }
  }
  return groups;
}

export function historicalPrice(p: Pick<Position,'symbol'|'assetType'>, day: string, prices: Quote[], currency?: string) {
  // Weekends may carry Friday's close. Do not silently stretch older observations across gaps.
  const weekday = new Date(day).getUTCDay();
  const historyMin = shiftDate(day,-14);
  const min = shiftDate(day,weekday===0 ? -2 : weekday===6 ? -1 : 0);
  return prices.filter(q=> (!currency || q.currency===currency) && q.symbol.toUpperCase()===p.symbol.toUpperCase() && (!q.assetType || q.assetType===p.assetType)
    && q.date<=day && q.date>=(q.source?.startsWith('history:')?historyMin:min) && q.price>0 && Number.isFinite(q.price) && q.source!=='rebuild' && q.dataTier!=='realtime'
    && !['stale','estimate','cached','delayed'].includes(q.dataTier ?? ''))
    .sort((a,b)=>b.date.localeCompare(a.date) || Number(b.source==='manual')-Number(a.source==='manual'))[0];
}

export function historicRate(code: string, day: string, history: Snapshot[], explicit?: number) {
  if (code==='CNY') return 1;
  const value = explicit ?? history.find(s=>s.date===day && s.dataQuality?.complete!==false)?.fxToCny?.[code];
  return validRate(value) ? value : NaN;
}

export function signedAdjustment(a: CashAdjustment) {
  return a.category==='tax' || a.category==='fee' ? -a.amount : a.amount;
}

export function cashDelta(t: Trade) {
  return (t.type==='buy' ? -1 : 1)*(t.settlementCny ?? t.total) - (t.fees ?? 0);
}

// Reconstruct original-currency cost without applying later purchases to earlier dates.
export function costAtDate(p: Position, trades: Trade[], day: string) {
  const rows=trades.filter(t=>instrumentKey(t)===instrumentKey(p)).sort((a,b)=>Date.parse(a.executedAt)-Date.parse(b.executedAt));
  const opening=p.quantity-rows.reduce((sum,t)=>sum+(t.type==='buy'?t.quantity:-t.quantity),0);
  const lots=Math.abs(opening)>1e-7 ? [{qty:opening,price:p.avgCost}] : [];
  for (const t of rows) {
    if (ledgerDate(t.executedAt)>day) break;
    if (t.type==='buy') lots.push({qty:t.quantity,price:purchaseCost(t)});
    else {
      let rest=t.quantity;
      for (const lot of lots) {
        const matched=Math.min(rest,lot.qty);
        lot.qty-=matched;
        rest-=matched;
      }
      if (rest>1e-7) return NaN;
    }
  }
  const qty=lots.reduce((n,l)=>n+l.qty,0);
  return qty>0 ? lots.reduce((n,l)=>n+l.qty*l.price,0)/qty : p.avgCost;
}
