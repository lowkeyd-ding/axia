import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { fetchSymbol } from '@/lib/externalPriceApi';
import { quoteMeta, quoteDay } from '@/lib/priceApi';
import { useAppStore as store, restoreRecordedCosts } from '@/lib/store';
import { ledgerInputs } from '@/lib/ledgerInputs';
import { computeAccountPnLRaw, computePositionPnLRaw } from '@/lib/hooks/usePnLStats';
import { computeCashFlowAdjustedPerformance } from '@/lib/performance';
import { historyTickers,fetchSeries } from '@/lib/server/historyFeeds';
import { closeAt,normalizePoints,periodEnds,type MarketHistory } from '@/lib/marketHistory';
import { buildSnapshotAtDate } from '@/lib/monthEndSnapshots';
import type { Trade,Snapshot } from '@/types';

const day='2026-12-23', now=day+'T04:00:00Z';
const rates={HKD:.85,USD:7,EUR:8,JPY:.05,GBP:9};
const manual={name:'Test',accountId:'a',symbol:'600519',assetType:'stock' as const,quantity:10,avgCost:100,currentPrice:120,buyDate:day};
function order(qty:number,price:number,fees=0) {
  const t:Omit<Trade,'id'|'createdAt'>={accountId:'a',symbol:manual.symbol,name:'Test',assetType:'stock',type:qty>0?'buy':'sell',
    quantity:Math.abs(qty),price,fees,total:Math.abs(qty)*price,executedAt:now};
  return store.getState().executeTrade(t);
}
function calculate(history:MarketHistory={}) {
  const s=store.getState(),ctx=ledgerInputs(s,history,day,rates);
  return {ctx,s,account:computeAccountPnLRaw('a',s.positions,s.accounts,rates,ctx.prices,ctx.trades,ctx),
    holding:s.positions.length?computePositionPnLRaw(s.positions[0],s.accounts,rates,ctx.prices,ctx.trades,ctx):null};
}
beforeEach(()=>{
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date(now));
  store.setState({positions:[],lots:[],snapshots:[],priceSnapshots:[],trades:[],cashAdjustments:[],transfers:[],economicEvents:[],
    accounts:[{id:'a',name:'test',type:'securities',currency:'CNY',balance:10000,createdAt:'2025-01-01',updatedAt:now}]});
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
it('skips opening capital in daily, monthly, yearly and snapshot P&L, including legacy lots',()=>{
  store.getState().addPosition(manual);
  store.setState({lots:store.getState().lots.map(l=>({...l,opening:undefined}))});
  const {s,ctx,account,holding}=calculate();
  for (const interval of ['daily','monthly','yearly'] as const) {
    expect(holding?.[interval]).toEqual({change:200,changePercent:20});
    expect(account[interval].change).toBe(200);
  }
  expect(s.accounts[0].balance).toBe(10000);
  expect(s.transfers).toHaveLength(0);
  const pair=[{date:'2026-12-22',totalValue:10000},{date:day,totalValue:11200}] as Snapshot[];
  expect(computeCashFlowAdjustedPerformance(pair,ctx.transfers)?.cumulativeReturn).toBe(200);
  expect(buildSnapshotAtDate({...ctx,date:'2026-12-22',accounts:s.accounts,positions:s.positions,priceSnapshots:ctx.prices,fxRates:rates})?.cash).toBe(10000);
});
it('preserves 1532 and its provenance across two purchases',()=>{
  const id=store.getState().addPosition(manual).data!.id;
  const quote={timestamp:now,source:'行情',tier:'realtime'};
  store.getState().updatePosition(id,{currentPrice:1532,quote});
  expect(order(2,100).position).toMatchObject({currentPrice:1532,quantity:12,quote});
  expect(order(1,200,10).position).toMatchObject({currentPrice:1532,quantity:13,quote});
  const {account,holding}=calculate();
  expect(holding?.daily.change).toBe(18506);
  expect(account.monthly.change).toBe(18506);
});
it('includes fees in FIFO costs once and restores the lot on rollback',()=>{
  store.getState().addPosition({...manual,quantity:9});
  const added=order(1,200,10);
  expect(added.position?.avgCost).toBe(111);
  expect(calculate().account.daily.change).toBe(90);
  expect(store.getState().deleteTrade(added.trade!.id).success).toBe(true);
  expect(store.getState().positions[0].avgCost).toBe(100);
  expect(store.getState().accounts[0].balance).toBe(10000);
});
it('includes manual opening even after full disposal, rejects overselling',()=>{
  store.getState().addPosition(manual);
  expect(order(-11,120,2).success).toBe(false);
  expect(order(-10,120,2).success).toBe(true);
  expect(calculate().account.yearly.change).toBe(198);
});
it('computes all three returns without snapshots and includes historical currency effects',()=>{
  store.getState().addPosition({...manual,buyDate:'2025-03-03',symbol:'00700'});
  const dates=periodEnds(day);
  const {holding}=calculate({
    'stock:00700':{symbol:'00700',kind:'stock',currency:'HKD',source:'test',points:dates.map((date,i)=>({date,close:[100,110,120][i]}))},
    'fx:HKD':{symbol:'HKD',kind:'fx',currency:'CNY',source:'test',points:dates.map(date=>({date,close:.9}))},
  });
  expect(holding?.daily.change).toBe(120);
  expect(holding?.monthly.change).toBe(30);
  expect(holding?.yearly.change).toBe(-60);
});
it('never uses future or stale closes across holidays',()=>{
  expect(periodEnds('2026-01-01')).toEqual(Array(3).fill('2025-12-31'));
  const points=normalizePoints([{date:'2026-10-09',close:22},{date:'2026-09-30',close:12},{date:'2026-10-06',close:0}],'2026-09-01','2026-11-01');
  const series={kind:'stock' as const,source:'test',currency:'CNY',symbol:'600519',points};
  expect(closeAt(series,'2026-10-07')?.close).toBe(12);
  expect(closeAt(series,'2026-10-30')).toBeUndefined();
});
it('repairs a verifiable legacy cost only once and leaves unrelated values intact',()=>{
  store.getState().addPosition({...manual,quantity:9});
  order(1,200,10);
  const {positions,lots,trades}=store.getState();
  const legacy=lots.map(l=>({...l,unitCost:undefined}));
  const initial={...positions[0],avgCost:110};
  const fixed=restoreRecordedCosts([initial],legacy,trades);
  expect(fixed[0].avgCost).toBe(111);
  expect(restoreRecordedCosts(fixed,legacy,trades)).toEqual(fixed);
  expect(restoreRecordedCosts([{...initial,avgCost:99}],legacy,trades)[0].avgCost).toBe(99);
  expect(restoreRecordedCosts([initial],legacy,[])[0]).toEqual(initial);
});
it('stores the date of a previous session instead of the refresh date',()=>{
  const quote={symbol:'00700',timestamp:'2026/12/22 16:08',price:344.6,source:'realtime' as const,change:0,changePercent:0};
  expect(quoteDay(quote)).toBe('2026-12-22');
  expect(quoteMeta(quote).tier).toBe('cached');
});
it('separates Hong Kong open, previous close, turnover and volume',async()=>{
  const body='var hq_str_hk00700="T,T,351.6,344.6,368,350.2,360.6,16,4.643,360.4,360.6,14334497268,39753549,0,0,631.641,333,2026/12/23,16:08";';
  vi.stubGlobal('fetch',async()=>new Response(body));
  expect(await fetchSymbol('00700')).toMatchObject({open:351.6,prevClose:344.6,price:360.6,volume:39753549,timestamp:'2026-12-23 16:08'});
});
it('labels pre-open quotes even when the provider repeats the last price',async()=>{
  const body='var hq_str_sh600519="'+['Stock',0,1535.84,1535.84,...Array(26).fill(0),day,'09:00:00'].join(',')+'";';
  vi.stubGlobal('fetch',async()=>new Response(body));
  expect(await fetchSymbol('600519')).toMatchObject({price:1535.84,dataTier:'cached'});
});
it('handles HK aliases and Shanghai ETFs',()=>{
  expect(historyTickers('700')).toEqual(['hk00700']);
  expect(historyTickers('0700.HK')).toEqual(['hk00700']);
  expect(historyTickers('510300')).toEqual(['sh510300']);
  expect(historyTickers('000300.SH')).toEqual(['sh000300']);
});
it('uses unadjusted closes and an alternate feed on partial failure',async()=>{
  const fetcher=vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(new Response(JSON.stringify({data:{sh600519:{day:[[day,'9','12']]}}})));
  vi.stubGlobal('fetch',fetcher);
  const result=await fetchSeries('stock','600519','2026-01-01',day);
  expect(fetcher.mock.calls[0][0]).toContain('fqt=0');
  expect(result.points).toEqual([{date:day,close:12}]);
});
it('reads fund net values as data without executing remote scripts',async()=>{
  vi.stubGlobal('fetch',async()=>new Response('var Data_netWorthTrend = [{"x":'+Date.parse(day+'T00:00:00+08:00')+',"y":2.15}];'));
  const result=await fetchSeries('fund','110022','2026-01-01',day);
  expect(result.points).toEqual([{date:day,close:2.15}]);
});

it('revalues opening principal at the corrected buy date without reusing the previous FX lock',()=>{
  const id=store.getState().addPosition({...manual,symbol:'00700',openingFx:.85}).data!.id;
  const buyDate='2026-02-03';
  store.getState().updatePosition(id,{buyDate});
  const {account,ctx}=calculate({'fx:HKD':{kind:'fx',symbol:'HKD',currency:'CNY',source:'test',points:[{date:buyDate,close:.9}]}});
  expect(ctx.transfers[0].fxToCny).toBe(.9);
  expect(account.yearly.change).toBe(120);
});
