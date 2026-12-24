import type { Account, Position, Lot, Trade, Transfer, Snapshot, PriceSnapshot, CashAdjustment } from '@/types';
import { getPositionCurrency, rateOf, validRate, type FxRates } from './fx';
import { historyRate, type MarketHistory } from './marketHistory';
import { ledgerDate } from './businessDate';

type Ledger = {accounts:Account[];positions:Position[];lots:Lot[];trades:Trade[];transfers:Transfer[];
  snapshots:Snapshot[];priceSnapshots:PriceSnapshot[];cashAdjustments:CashAdjustment[]};

// Manual starting shares are an in-kind contribution, not an extra debit to the cash account.
// Derive it from the original lot, including after FIFO sales. Never persist these projection rows.
export function ledgerInputs(state:Ledger, history:MarketHistory, today:string, rates:FxRates) {
  const {positions,accounts,lots,snapshots}=state;
  const trades=[...state.trades];
  const transfers=[...state.transfers];
  const fx=(code:string,date:string)=>code==='CNY'?1:
    snapshots.find(s=>s.date===date && s.dataQuality?.complete!==false)?.fxToCny?.[code] ??
    (date===today?rateOf(rates,code):historyRate(history,code,date));
  const byId=new Map(positions.map(p=>[p.id,p]));
  const linked=new Map(state.trades.filter(t=>t.positionId).map(t=>[t.positionId!,t]));
  for (const lot of lots) {
    if (lot.sourceTradeId || lot.quantity<=0) continue;
    const live=byId.get(lot.positionId);
    const p=live ?? linked.get(lot.positionId);
    if (!p || (!live && !lot.deletedAt)) continue;
    const related=state.trades.filter(t=>t.positionId===lot.positionId);
    if (!lot.opening && related.some(t=>t.type==='buy' && t.quantity===lot.quantity && t.executedAt===lot.executedAt)) continue;
    const residual=(live?.quantity ?? 0)-related.reduce((n,t)=>n+(t.type==='buy'?t.quantity:-t.quantity),0);
    if (Math.abs(residual-lot.quantity)>1e-6) continue;
    const code=getPositionCurrency(p.symbol,p.assetType,live?.currency,accounts.find(a=>a.id===p.accountId)?.currency || 'CNY');
    const date=ledgerDate(lot.executedAt);
    const when=ledgerDate(lot.createdAt)===date?lot.createdAt:lot.executedAt;
    const total=lot.quantity*lot.price;
    const fxToCny=lot.fxToCny ?? fx(code,date);
    const common={id:'opening-'+lot.id,inKind:true,createdAt:when,fxToCny};
    trades.push({...common,positionId:lot.positionId,accountId:p.accountId,symbol:p.symbol,name:p.name,assetType:p.assetType,
      type:'buy',quantity:lot.quantity,price:lot.price,total,fees:0,executedAt:when});
    transfers.push({...common,fromAccountId:'external',toAccountId:p.accountId,currency:code,amount:total});
  }
  const valuedTransfers=transfers.map(t=>{
    if (t.currency==='CNY' || validRate(t.fxToCny)) return t;
    const value=fx(t.currency,ledgerDate(t.createdAt));
    return validRate(value)?{...t,fxToCny:value,fxSource:'历史估值'}:t;
  });
  const prices=[...state.priceSnapshots];
  for (const series of Object.values(history)) {
    const assetType=series.kind;
    if (assetType==='fx') continue;
    for (const point of series.points) {
      prices.push({id:assetType+series.symbol+point.date,symbol:series.symbol,assetType,
        date:point.date,currency:series.currency,price:point.close,dataTier:'confirmed',
        source:'history:'+series.source,createdAt:point.date});
    }
  }
  return {trades,transfers:valuedTransfers,prices,history,snapshots,cashAdjustments:state.cashAdjustments};
}
