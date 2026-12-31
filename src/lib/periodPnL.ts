import { historyRate, type MarketHistory } from './marketHistory';
import { getPositionCurrency, rateOf, type FxRates } from './fx';
import { getBusinessDate, ledgerDate } from './businessDate';
import { cashDelta, historicalPrice, historicRate, holdingGroups, instrumentKey, quantityAtDate, signedAdjustment, type Quote } from './returnEngine';
import { transferAmount } from './performance';
import type { Position, Account, Trade, Snapshot, Transfer, CashAdjustment } from '@/types';

export interface PeriodPnL {
  change: number;
  changePercent: number;
  excluded?: string[];
}
// Optional, local-only reconciliation. The chart and assistant need only the totals.
export interface PeriodLine {
  label:string;
  basis:string;
  opening:number;
  ending:number;
  adjustment:number;
  gain:number;
  issue?:string;
}
export interface PnLStats {
  daily: PeriodPnL;
  monthly: PeriodPnL;
  yearly: PeriodPnL;
}

export type Context = { history?: MarketHistory; snapshots?: Snapshot[]; transfers?: Transfer[]; cashAdjustments?: CashAdjustment[] };
function result(change: number, denominator: number, excluded: string[] = []): PeriodPnL {
  return {
    change: Number.isFinite(change) ? Math.round(change*100)/100 : NaN,
    changePercent: Number.isFinite(change) && Number.isFinite(denominator) && denominator>0 ? change/denominator*100 : NaN,
    ...(excluded.length ? {excluded} : {}),
  };
}

export function createPeriodEvaluator(positions: Position[],accounts: Account[],rates: FxRates,prices: Quote[],trades: Trade[],
  {snapshots=[],transfers=[],cashAdjustments=[],history={}}: Context, single=false, today=getBusinessDate()) {
  const dates=new Map<string,string>();
  function dayOf(timestamp:string) {
    const cached=dates.get(timestamp);
    if (cached!==undefined) return cached;
    const day=ledgerDate(timestamp);
    dates.set(timestamp,day);
    return day;
  }
  const rateAt=(code:string,day:string,explicit?:number)=>{
    const locked=historicRate(code,day,snapshots,explicit);
    return Number.isFinite(locked)?locked:historyRate(history,code,day) ?? NaN;
  };
  const byAccount=new Map(accounts.map(a=>[a.id,a]));
  const executions=trades.filter(t=>byAccount.has(t.accountId) && (!single || (instrumentKey(t)===instrumentKey(positions[0]) && (!t.positionId || t.positionId===positions[0].id))));
  const holdings=holdingGroups(positions,executions);
  const seen=new Set<string>(), repeated=new Set<string>();
  for (const p of positions) {
    const key=instrumentKey(p);
    if (seen.has(key)) repeated.add(key);
    seen.add(key);
  }
  const ccy=(p:Position)=>getPositionCurrency(p.symbol,p.assetType,p.currency,byAccount.get(p.accountId)?.currency || 'CNY');
  const currentValue=(p:Position)=>p.quantity===0 ? 0 :
    p.quantity>0 && p.currentPrice>0 ? p.quantity*p.currentPrice*rateOf(rates,ccy(p)) : NaN;
  const cashValue=(amount:number,code:string)=>amount===0 ? 0 : amount*rateOf(rates,code);
  // ledgerInputs creates an in-kind trade and transfer with the same ID for an opening lot.
  const contributions=new Map(transfers.filter(t=>t.inKind).map(t=>[t.id,t]));

  // A chart evaluates many dates. Index only once, while retaining the same
  // quote priority and holiday handling as the daily/monthly/yearly cards.
  const quotesBySymbol=new Map<string, Quote[]>();
  for (const q of prices) {
    const key=q.symbol.toUpperCase();
    if (!quotesBySymbol.has(key)) quotesBySymbol.set(key,[]);
    quotesBySymbol.get(key)!.push(q);
  }

  return function period(day:string, skippedKeys?:string[], audit?:PeriodLine[]):PeriodPnL {
    const baseline=snapshots.find(s=>s.date===day && s.dataQuality?.complete!==false);
    const values=baseline?.accountValues?.filter(a=>byAccount.has(a.accountId)) ?? [];
    const complete=!single && baseline && byAccount.size>0 && values.length===byAccount.size
      && new Set(values.map(a=>a.accountId)).size===byAccount.size && values.every(a=>Number.isFinite(a.value));
    // Older reconstructed snapshots could contain only the last of several
    // rows of the same instrument. Recover missing rows without rewriting history.
    const savedIds=new Set(baseline?.positionValues?.map(v=>v.positionId));
    const missingDuplicate=complete && !baseline.asOf && repeated.size>0 && savedIds.size>0 && holdings.some(({position:p,rows})=>
      repeated.has(instrumentKey(p)) && !savedIds.has(p.id) && quantityAtDate(p,rows,day,dayOf)>0);
    const exact=complete && !missingDuplicate;
    const after=(timestamp:string)=>exact && baseline.asOf
      ? Date.parse(timestamp)>Date.parse(baseline.asOf) : dayOf(timestamp)>day;
    const flows=transfers.filter(t=>after(t.createdAt));
    const adjustments=cashAdjustments.filter(a=>after(a.occurredAt));
    // Older imports can have starting shares but no linked opening lot.
    function principal(p:Position, rows:Trade[]) {
      if (!p.buyDate || !after(p.buyDate)) return 0;
      const residual=p.quantity-rows.reduce((n,t)=>n+(t.type==='buy'?t.quantity:-t.quantity),0);
      if (residual<1e-6) return 0;
      if (rows.length) return NaN;
      const date=dayOf(p.buyDate);
      return residual*p.avgCost*(date===today ? rateOf(rates,ccy(p)) : rateAt(ccy(p),date,p.openingFx));
    }
    // A complete account snapshot already values manual holdings without a market quote.
    if (exact) {
      const base=values.reduce((n,a)=>n+a.value,0);
      const current=positions.reduce((n,p)=>n+currentValue(p),0)
        + accounts.reduce((n,a)=>n+cashValue(a.balance,a.currency),0);
      let external=holdings.reduce((n,g)=>g.ambiguous ? NaN : n+principal(g.position,g.rows),0);
      for (const t of flows) {
        const sign=Number(byAccount.has(t.toAccountId))-Number(byAccount.has(t.fromAccountId));
        if (sign) external+=sign*transferAmount(t,snapshots);
      }
      if (Number.isFinite(current-base-external)) {
        audit?.push({label:'账户合计',basis:'期初账户快照',opening:base,ending:current,adjustment:-external,gain:current-base-external});
        return result(current-base-external,base+Math.max(0,external));
      }
    }

    let base=0, change=0, invested=0, external=0, included=0;
    const excluded:string[]=[];
    const linkedCash=new Map<string,number>();
    const linkedAdjustments=new Set<CashAdjustment>();
    const linkedTransfers=new Set<string>();
    for (const {position:p,rows,ambiguous} of holdings) {
      const orders=rows.filter(t=>after(t.executedAt));
      const qty=quantityAtDate(p,rows,day,dayOf);
      const code=ccy(p);
      let opening=0, basis='', issue='';
      if (audit && qty===0) {
        const entry=orders.find(t=>t.inKind);
        const recorded=entry?.executedAt ?? (!rows.length && p.buyDate && after(p.buyDate) ? p.buyDate : undefined);
        basis=recorded ? '按 '+dayOf(recorded)+' 录入本金计算' : '期初无持仓';
      }
      const saved=complete && baseline.positionValues?.find(v=>v.positionId===p.id);
      if (ambiguous) {
        opening=NaN;
        issue='同代码交易未关联具体持仓';
      }
      else if (saved && Number.isFinite(saved.value) && saved.value>0) {
        opening=saved.value;
        basis='期初持仓快照';
      } else if (qty>0) {
        const quote=historicalPrice(p,day,quotesBySymbol.get(p.symbol.toUpperCase()) ?? [],code);
        const fx=rateAt(code,day);
        opening=quote ? qty*quote.price*fx : NaN;
        if (audit) {
          if (!quote) issue='缺少期初 '+code+' 报价';
          else if (!Number.isFinite(fx)) issue='缺少期初 '+code+' 汇率';
          else basis=quote.date+' · '+qty+' × '+quote.price+' '+code+(code==='CNY'?'':' × '+fx);
        }
      } else if (!Number.isFinite(qty) || qty<0) {
        opening=NaN;
        issue='缺少买入日期或期初数量无法还原';
      }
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
      const gain=ending-opening+proceeds-funding;
      if (audit && (p.quantity || orders.length || opening || proceeds || !Number.isFinite(gain))) {
        if (!issue && !Number.isFinite(ending)) issue=p.currentPrice>0 ? '缺少今日 '+code+' 汇率' : '缺少现价';
        if (!issue && !Number.isFinite(funding)) issue='缺少录入本金或入账汇率';
        if (!issue && !Number.isFinite(gain)) issue='缺少交易结算汇率';
        const label=[byAccount.get(p.accountId)?.name,p.name,p.symbol].filter(Boolean).join(' · ');
        audit.push({label,basis,opening,ending,adjustment:proceeds-funding,gain,issue});
      }
      if (!Number.isFinite(gain)) {
        skippedKeys?.push('position:'+instrumentKey(p)+'|'+p.id);
        excluded.push(p.name || p.symbol || '未命名持仓');
        continue;
      }
      // A flat round trip still has real flows. Empty rows on an old closed
      // position must not turn an otherwise unpriced period into a 0% return.
      if (opening || ending || funding || proceeds ||
          orders.some(t => !t.inKind && Math.abs(cashDelta(t)) > 0) ||
          related.some(a => Math.abs(signedAdjustment(a)) > 0)) included++;
      base+=opening;
      change+=gain;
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
        const ending=cashValue(endCash,a.currency);
        const gain=ending-opening-net;
        if (audit && (opening || ending || net || !Number.isFinite(gain))) {
          const issue=!Number.isFinite(opening) ? '缺少期初 '+a.currency+' 汇率' :
            !Number.isFinite(ending) ? '缺少今日 '+a.currency+' 汇率' :
            !Number.isFinite(net) ? '缺少出入金汇率' : undefined;
          audit.push({label:a.name+' · 现金',basis:'已剔除归入持仓的交易和分红',opening,ending,adjustment:-net,gain,issue});
        }
        if (!Number.isFinite(gain)) {
          skippedKeys?.push('cash:'+a.id);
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
  };
}
