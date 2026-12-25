'use client';

import { useValuation } from '@/components/MarketHistory';
import { historyRate,periodEnds,type MarketHistory } from '../marketHistory';
import { useMemo } from 'react';
import { useAppStore } from '@/lib/store';
import { useFxRates } from './useFxRates';
import { getPositionCurrency, rateOf, type FxRates } from '@/lib/fx';
import { getBusinessDate, ledgerDate } from '@/lib/businessDate';
import { cashDelta, historicalPrice, historicRate, holdingsIncludingClosed, instrumentKey, quantityAtDate, signedAdjustment, type Quote } from '@/lib/returnEngine';
import { transferAmount } from '@/lib/performance';
import type { Position, Account, Trade, Snapshot, Transfer, CashAdjustment } from '@/types';

export interface PeriodPnL {
  change: number;
  changePercent: number;
  excluded?: string[];
}
export interface PnLStats {
  daily: PeriodPnL;
  monthly: PeriodPnL;
  yearly: PeriodPnL;
}

type Context = { history?: MarketHistory; snapshots?: Snapshot[]; transfers?: Transfer[]; cashAdjustments?: CashAdjustment[] };
function result(change: number, denominator: number, excluded: string[] = []): PeriodPnL {
  return {
    change: Number.isFinite(change) ? Math.round(change*100)/100 : NaN,
    changePercent: Number.isFinite(change) && Number.isFinite(denominator) && denominator>0 ? change/denominator*100 : NaN,
    ...(excluded.length ? {excluded} : {}),
  };
}

function calculate(positions: Position[],accounts: Account[],rates: FxRates,prices: Quote[],trades: Trade[],
  {snapshots=[],transfers=[],cashAdjustments=[],history={}}: Context, single=false): PnLStats {
  const today=getBusinessDate();
  const rateAt=(code:string,day:string,explicit?:number)=>{
    const locked=historicRate(code,day,snapshots,explicit);
    return Number.isFinite(locked)?locked:historyRate(history,code,day) ?? NaN;
  };
  const byAccount=new Map(accounts.map(a=>[a.id,a]));
  const executions=trades.filter(t=>byAccount.has(t.accountId) && (!single || instrumentKey(t)===instrumentKey(positions[0])));
  const holdings=holdingsIncludingClosed(positions,executions);
  const ccy=(p:Position)=>getPositionCurrency(p.symbol,p.assetType,p.currency,byAccount.get(p.accountId)?.currency || 'CNY');
  const currentValue=(p:Position)=>p.quantity===0 ? 0 :
    p.quantity>0 && p.currentPrice>0 ? p.quantity*p.currentPrice*rateOf(rates,ccy(p)) : NaN;
  const cashValue=(amount:number,code:string)=>amount===0 ? 0 : amount*rateOf(rates,code);
  const rowsByKey=new Map<string,Trade[]>();
  for (const t of executions) {
    const key=instrumentKey(t);
    if (!rowsByKey.has(key)) rowsByKey.set(key,[]);
    rowsByKey.get(key)!.push(t);
  }
  // ledgerInputs creates an in-kind trade and transfer with the same ID for an opening lot.
  const contributions=new Map(transfers.filter(t=>t.inKind).map(t=>[t.id,t]));

  function period(day:string):PeriodPnL {
    const baseline=snapshots.find(s=>s.date===day && s.dataQuality?.complete!==false);
    const values=baseline?.accountValues?.filter(a=>byAccount.has(a.accountId)) ?? [];
    const exact=!single && baseline && byAccount.size>0 && values.length===byAccount.size
      && new Set(values.map(a=>a.accountId)).size===byAccount.size && values.every(a=>Number.isFinite(a.value));
    const after=(timestamp:string)=>exact && baseline.asOf
      ? Date.parse(timestamp)>Date.parse(baseline.asOf) : ledgerDate(timestamp)>day;
    const flows=transfers.filter(t=>after(t.createdAt));
    const adjustments=cashAdjustments.filter(a=>after(a.occurredAt));
    // Older imports can have starting shares but no linked opening lot.
    function principal(p:Position, rows:Trade[]) {
      if (!p.buyDate || !after(p.buyDate)) return 0;
      const residual=p.quantity-rows.reduce((n,t)=>n+(t.type==='buy'?t.quantity:-t.quantity),0);
      if (residual<1e-6) return 0;
      if (rows.length) return NaN;
      const date=ledgerDate(p.buyDate);
      return residual*p.avgCost*(date===today ? rateOf(rates,ccy(p)) : rateAt(ccy(p),date,p.openingFx));
    }
    // A complete account snapshot already values manual holdings without a market quote.
    if (exact) {
      const base=values.reduce((n,a)=>n+a.value,0);
      const current=positions.reduce((n,p)=>n+currentValue(p),0)
        + accounts.reduce((n,a)=>n+cashValue(a.balance,a.currency),0);
      let external=positions.reduce((n,p)=>n+principal(p,rowsByKey.get(instrumentKey(p)) ?? []),0);
      for (const t of flows) {
        const sign=Number(byAccount.has(t.toAccountId))-Number(byAccount.has(t.fromAccountId));
        if (sign) external+=sign*transferAmount(t,snapshots);
      }
      if (Number.isFinite(current-base-external)) return result(current-base-external,base+Math.max(0,external));
    }

    let base=0, change=0, invested=0, external=0, included=0;
    const excluded:string[]=[];
    const linkedCash=new Map<string,number>();
    const linkedAdjustments=new Set<CashAdjustment>();
    const linkedTransfers=new Set<string>();
    for (const p of holdings) {
      const rows=rowsByKey.get(instrumentKey(p)) ?? [];
      const orders=rows.filter(t=>after(t.executedAt));
      const qty=quantityAtDate(p,rows,day);
      const code=ccy(p);
      let opening=0;
      const saved=exact && baseline.positionValues?.find(v=>v.positionId===p.id);
      if (saved && Number.isFinite(saved.value) && saved.value>0) {
        opening=saved.value;
      } else if (qty>0) {
        const quote=historicalPrice(p,day,prices);
        opening=quote?.currency===code ? qty*quote.price*rateAt(code,day) : NaN;
      } else if (!Number.isFinite(qty) || qty<0) opening=NaN;
      const ending=currentValue(p);
      let funding=principal(p,rows), proceeds=0, purchases=0;
      const related=adjustments.filter(a=>a.accountId===p.accountId && a.symbol===p.symbol && !linkedAdjustments.has(a));
      if (single) {
        for (const t of orders) {
          const rate=t.settlementCny!=null ? 1 : rateAt(code,ledgerDate(t.executedAt),t.fxToCny);
          const cash=cashDelta(t)*rate;
          proceeds+=cash;
          if (t.type==='buy') purchases-=cash;
        }
        for (const a of related) proceeds+=signedAdjustment(a)*rateAt(a.currency,ledgerDate(a.occurredAt),a.fxToCny);
      } else {
        // Attribute each trade, fee and tagged dividend exactly once. Reverse them out
        // of cash even for skipped holdings, so a sale cannot appear as a cash gain.
        let delta=0;
        for (const t of orders) {
          if (!t.inKind) delta+=cashDelta(t);
          else {
            const flow=contributions.get(t.id);
            linkedTransfers.add(t.id);
            funding+=flow ? transferAmount(flow,snapshots) : NaN;
          }
        }
        for (const a of related) {
          linkedAdjustments.add(a);
          delta+=signedAdjustment(a);
        }
        linkedCash.set(p.accountId,(linkedCash.get(p.accountId) ?? 0)+delta);
        proceeds=cashValue(delta,byAccount.get(p.accountId)?.currency || 'CNY');
      }
      if (!Number.isFinite(ending-opening+proceeds-funding)) {
        excluded.push(p.name || p.symbol || '未命名持仓');
        continue;
      }
      // A flat round trip still has real flows. Empty rows on an old closed
      // position must not turn an otherwise unpriced period into a 0% return.
      if (opening || ending || funding || proceeds ||
          orders.some(t => !t.inKind && Math.abs(cashDelta(t)) > 0) ||
          related.some(a => Math.abs(signedAdjustment(a)) > 0)) included++;
      base+=opening;
      change+=ending-opening+proceeds-funding;
      if (single) invested+=funding+purchases;
      else external+=funding;
    }

    if (!single) {
      for (const a of accounts) {
        let endCash=a.balance-(linkedCash.get(a.id) ?? 0);
        let openingCash=endCash, net=0;
        for (const t of flows) {
          if (linkedTransfers.has(t.id)) continue;
          const sign=Number(t.toAccountId===a.id)-Number(t.fromAccountId===a.id);
          if (!sign) continue;
          if (!t.inKind) openingCash-=sign*t.amount;
          if (byAccount.has(t.fromAccountId) && byAccount.has(t.toAccountId)) {
            // Neutralize both sides even if the other account's cash cannot be valued.
            endCash-=sign*t.amount;
          } else {
            net+=sign*transferAmount(t,snapshots);
          }
        }
        for (const adj of adjustments) {
          if (adj.accountId===a.id && !linkedAdjustments.has(adj)) openingCash-=signedAdjustment(adj);
        }
        const opening=Math.abs(openingCash)<=0.00001 ? 0 : openingCash*rateAt(a.currency,day);
        const gain=cashValue(endCash,a.currency)-opening-net;
        if (!Number.isFinite(gain)) {
          excluded.push(a.name+'现金');
          continue;
        }
        // Idle cash alone must not turn an entirely unpriced portfolio into a 0% return.
        if (Math.abs(gain)>1e-8) included++;
        base+=opening;
        change+=gain;
        external+=net;
      }
    }
    if (excluded.length && !included) return result(NaN,NaN,excluded);
    return result(change,base+invested+Math.max(0,external),excluded);
  }
  const [daily,monthly,yearly]=periodEnds(today).map(period);
  return {daily,monthly,yearly};
}

export function computeAccountPnLRaw(id:string,positions:Position[],accounts:Account[],rates:FxRates,prices:Quote[]=[],trades:Trade[]=[],ctx:Context={}) {
  return calculate(positions.filter(p=>p.accountId===id),accounts.filter(a=>a.id===id),rates,prices,trades,ctx);
}
export function computePositionPnLRaw(p:Position,accounts:Account[],rates:FxRates,prices:Quote[]=[],trades:Trade[]=[],ctx:Context={}) {
  return calculate([p],accounts,rates,prices,trades,ctx,true);
}

export function usePnLStats(accountId?:string):PnLStats {
  const {positions,accounts}=useAppStore();
  const ctx=useValuation();
  const {trades,prices:priceSnapshots}=ctx;
  const {rates}=useFxRates();
  return useMemo(()=>{
    return accountId ? computeAccountPnLRaw(accountId,positions,accounts,rates,priceSnapshots,trades,ctx)
      : calculate(positions,accounts,rates,priceSnapshots,trades,ctx);
  },[positions,accounts,trades,priceSnapshots,ctx,rates,accountId]);
}
