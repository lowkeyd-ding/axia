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
}
export interface PnLStats {
  daily: PeriodPnL;
  monthly: PeriodPnL;
  yearly: PeriodPnL;
}

type Context = { history?: MarketHistory; snapshots?: Snapshot[]; transfers?: Transfer[]; cashAdjustments?: CashAdjustment[] };
const missing = () => ({change: NaN,changePercent: NaN});

function calculate(positions: Position[],accounts: Account[],rates: FxRates,prices: Quote[],trades: Trade[],
  {snapshots=[],transfers=[],cashAdjustments=[],history={}}: Context, single=false): PnLStats {
  const today=getBusinessDate();
  const rateAt=(code:string,day:string,explicit?:number)=>{
    const locked=historicRate(code,day,snapshots,explicit);
    return Number.isFinite(locked)?locked:historyRate(history,code,day) ?? NaN;
  };
  const ids=new Set(accounts.map(a=>a.id));
  const executions=trades.filter(t=>ids.has(t.accountId) && (!single || instrumentKey(t)===instrumentKey(positions[0])));
  const holdings=holdingsIncludingClosed(positions,executions);
  const ccy=(p:Position)=>getPositionCurrency(p.symbol,p.assetType,p.currency,accounts.find(a=>a.id===p.accountId)?.currency || 'CNY');
  const current=positions.reduce((n,p)=>n+p.currentPrice*p.quantity*rateOf(rates,ccy(p)),0)
    + (single?0:accounts.reduce((n,a)=>a.balance?n+a.balance*rateOf(rates,a.currency):n,0));
  function period(day:string):PeriodPnL {
    const baseline=snapshots.find(s=>s.date===day);
    if (baseline?.dataQuality?.complete===false || !Number.isFinite(current)) return missing();
    const values=baseline?.accountValues?.filter(a=>ids.has(a.accountId)) ?? [];
    const exact=!single && baseline && values.length===ids.size && ids.size>0;
    const after=(timestamp:string)=>exact && baseline?.asOf
      ? Date.parse(timestamp)>Date.parse(baseline.asOf) : ledgerDate(timestamp)>day;
    let base=0, change=0, invested=0, external=0;
    const inPeriod=executions.filter(t=>after(t.executedAt));
    for (const t of transfers) {
      if (single || !after(t.createdAt)) continue;
      const sign=Number(ids.has(t.toAccountId))-Number(ids.has(t.fromAccountId));
      if (sign) external+=sign*transferAmount(t,snapshots);
    }
    // Compatibility for direct callers and imports without an opening lot.
    for (const p of positions) {
      if (!p.buyDate || !after(p.buyDate)) continue;
      const rows=executions.filter(t=>instrumentKey(t)===instrumentKey(p));
      const residual=p.quantity-rows.reduce((n,t)=>n+(t.type==='buy'?t.quantity:-t.quantity),0);
      if (residual<1e-6) continue;
      if (rows.length) return missing();
      const code=ccy(p);
      const opening=ledgerDate(p.buyDate);
      const principal=residual*p.avgCost*(opening===today ? rateOf(rates,code) : rateAt(code,opening,p.openingFx));
      if (single) invested+=principal;
      else external+=principal;
    }
    if (exact) {
      base=values.reduce((n,a)=>n+a.value,0);
      change=current-base-external;
    } else {
      // Rebuild from opening shares + all executions, including exits. No price is needed at zero shares.
      for (const p of holdings) {
        const code=ccy(p);
        const qty=quantityAtDate(p,executions,day);
        if (!Number.isFinite(qty) || qty<0) return missing();
        if (qty>0) {
          const quote=historicalPrice(p,day,prices);
          if (!quote || quote.currency!==code) return missing();
          base+=qty*quote.price*rateAt(code,day);
        }
      }
      if (!single) {
        // Reverse each movement in account currency before valuing opening cash at opening FX.
        for (const a of accounts) {
          let balance=a.balance ?? 0;
          for (const t of inPeriod) if (!t.inKind && t.accountId===a.id) balance-=cashDelta(t);
          for (const t of transfers) if (!t.inKind && after(t.createdAt)) {
            if (t.fromAccountId===a.id) balance+=t.amount;
            if (t.toAccountId===a.id) balance-=t.amount;
          }
          for (const adj of cashAdjustments) if (adj.accountId===a.id && after(adj.occurredAt)) balance-=signedAdjustment(adj);
          if (Math.abs(balance)>0.00001) base+=balance*rateAt(a.currency,day);
        }
        change=current-base-external;
      } else {
        change=current-base-invested;
        for (const t of inPeriod) {
          const rate=t.settlementCny!=null ? 1 : rateAt(ccy(positions[0]),ledgerDate(t.executedAt),t.fxToCny);
          const cash=cashDelta(t)*rate;
          change+=cash;
          if (t.type==='buy') invested-=cash;
        }
        for (const a of cashAdjustments) if (a.accountId===positions[0].accountId && a.symbol===positions[0].symbol && after(a.occurredAt)) {
          change+=signedAdjustment(a)*rateAt(a.currency,ledgerDate(a.occurredAt),a.fxToCny);
        }
      }
    }
    if (!Number.isFinite(change)) return missing();
    const denom=base+invested+Math.max(0,external);
    return {change:Math.round(change*100)/100,changePercent:denom>0?change/denom*100:NaN};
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
