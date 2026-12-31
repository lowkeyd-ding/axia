'use client';

import { useValuation } from '@/components/MarketHistory';
import { periodEnds } from '../marketHistory';
import { useMemo } from 'react';
import { useAppStore } from '@/lib/store';
import { useFxRates } from './useFxRates';
import type { FxRates } from '../fx';
import { getBusinessDate } from '../businessDate';
import type { Quote } from '../returnEngine';
import type { Position, Account, Trade } from '@/types';
import { createPeriodEvaluator, type Context, type PeriodLine, type PnLStats } from '../periodPnL';
export type { PeriodPnL, PnLStats } from '../periodPnL';

function calculate(positions: Position[],accounts: Account[],rates: FxRates,prices: Quote[],trades: Trade[],
  ctx:Context,single=false,yearLines?:PeriodLine[]):PnLStats {
  const today=getBusinessDate();
  const period=createPeriodEvaluator(positions,accounts,rates,prices,trades,ctx,single,today);
  const [daily,monthly,yearly]=periodEnds(today).map((day,i)=>period(day,undefined,i===2 ? yearLines : undefined));
  return {daily,monthly,yearly};
}

export function computeAccountPnLRaw(id:string,positions:Position[],accounts:Account[],rates:FxRates,prices:Quote[]=[],trades:Trade[]=[],ctx:Context={}) {
  return calculate(positions.filter(p=>p.accountId===id),accounts.filter(a=>a.id===id),rates,prices,trades,ctx);
}
export function computePositionPnLRaw(p:Position,accounts:Account[],rates:FxRates,prices:Quote[]=[],trades:Trade[]=[],ctx:Context={}) {
  return calculate([p],accounts,rates,prices,trades,ctx,true);
}

export function usePnLStats(accountId?:string) {
  const {positions,accounts}=useAppStore();
  const ctx=useValuation();
  const {trades,prices:priceSnapshots}=ctx;
  const {rates}=useFxRates();
  return useMemo(()=>{
    const yearLines:PeriodLine[]=[];
    const stats=accountId ? computeAccountPnLRaw(accountId,positions,accounts,rates,priceSnapshots,trades,ctx)
      : calculate(positions,accounts,rates,priceSnapshots,trades,ctx,false,yearLines);
    return {...stats,yearLines};
  },[positions,accounts,trades,priceSnapshots,ctx,rates,accountId]);
}
