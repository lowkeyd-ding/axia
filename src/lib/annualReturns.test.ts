import { describe, expect, it } from 'vitest';
import type { Account, Position, Snapshot, Trade } from '@/types';
import { emptyRates } from './fx';
import { ledgerInputs } from './ledgerInputs';
import { createPeriodEvaluator, type PeriodLine } from './periodPnL';
import { netReturnSeries, returnObservations } from './returnTrend';
import { buildSnapshotAtDate } from './monthEndSnapshots';
import { historyStart, type MarketHistory } from './marketHistory';

const start='2025-12-31', today='2026-12-31';
const account:Account={id:'a',name:'证券',currency:'CNY',balance:0,type:'securities',createdAt:'2024-01-01',updatedAt:today};
const p:Position={id:'first',accountId:'a',assetType:'stock',symbol:'01234',name:'示例港股',
  quantity:20000,avgCost:90,currentPrice:70,buyDate:'2024-01-01',createdAt:'2024-01-01',updatedAt:today};
const other={...p,id:'second',quantity:10000};
const rates={...emptyRates(),HKD:.85};
const history:MarketHistory={
  'stock:01234':{kind:'stock',symbol:'01234',source:'test',currency:'HKD',points:[{date:start,close:120}]},
  'fx:HKD':{kind:'fx',symbol:'HKD',source:'test',currency:'CNY',points:[{date:start,close:.9}]},
};
const state={positions:[p,other],accounts:[account],trades:[],lots:[],snapshots:[],transfers:[],cashAdjustments:[],priceSnapshots:[]};
function run(input:Parameters<typeof ledgerInputs>[0]=state) {
  const ctx=ledgerInputs(input,history,today,rates);
  const evaluate=createPeriodEvaluator(input.positions,input.accounts,rates,ctx.prices,ctx.trades,ctx,false,today);
  const lines:PeriodLine[]=[];
  return {year:evaluate(start,undefined,lines),lines,chart:netReturnSeries(returnObservations(input.positions,input.accounts,rates,ctx,today),today,365)};
}

describe('年度收益对账',()=>{
  it('保留同账户同代码的每笔持仓，年末与近 365 天一致',()=>{
    const expected=30000*(70*.85-120*.9);
    const {year,chart}=run();
    expect(year.change).toBe(expected);
    expect(chart.points.at(-1)?.value).toBe(expected);
    expect(run({...state,positions:[other,p]}).year.change).toBe(expected);
  });

  it('每笔手工期初批次只分配一次，本年卖出扣除手续费',()=>{
    const lots=state.positions.map(row=>({id:'lot-'+row.id,positionId:row.id,opening:true,quantity:row.quantity,
      remainingQuantity:row===p?19000:row.quantity,price:90,fees:0,executedAt:row.createdAt,createdAt:row.createdAt}));
    const sale:Trade={id:'sale',positionId:p.id,accountId:'a',symbol:p.symbol,name:p.name,assetType:'stock',
      type:'sell',quantity:1000,price:80,total:80000,settlementCny:68000,fees:10,executedAt:today,createdAt:today};
    const {year}=run({...state,positions:[{...p,quantity:19000},other],lots,trades:[sale],accounts:[{...account,balance:67990}]});
    expect(year.change).toBe(29000*70*.85+67990-30000*120*.9);
    expect(year.excluded).toBeUndefined();
  });

  it('跨账户相同代码分别计入',()=>{
    expect(run({...state,positions:[p,{...other,accountId:'b'}],accounts:[account,{...account,id:'b'}]}).year.change).toBe(-1455000);
  });

  it('中间日期漏掉持仓时不得为了多画点而丢弃年初损失',()=>{
    const rows=[{date:start,remaining:-1455000,scope:'all',excluded:[]},
      ...['2026-06-01','2026-09-01'].map(date=>({date,remaining:-10000,scope:'part',excluded:['示例港股']}))];
    const result=netReturnSeries(rows,today,365);
    expect(result.points).toEqual([{date:start,value:0},{date:today,value:-1455000}]);
    expect(result.omitted).toBe(2);
  });

  it('快照重建保留每笔，旧快照漏掉同代码持仓时按历史行情补算',()=>{
    const ctx=ledgerInputs(state,history,today,rates);
    const snapshot=buildSnapshotAtDate({...state,date:start,priceSnapshots:ctx.prices,fxRates:rates,historicalFx:{HKD:.9}});
    expect(snapshot?.positionValues.map(row=>row.quantity)).toEqual([20000,10000]);
    expect(snapshot?.totalValue).toBe(3240000);
    const old={...snapshot,totalValue:1080000,positionValues:snapshot!.positionValues.slice(1),
      accountValues:[{...snapshot!.accountValues[0],value:1080000}]} as Snapshot;
    const result=run({...state,snapshots:[old]});
    expect(result.year.change).toBe(-1455000);
    expect(result.lines.map(row=>row.gain)).toEqual([-970000,-485000]);
    expect(old.totalValue).toBe(1080000);
  });

  it('无匹配币种的手工报价不能挡住正确币种的历史报价',()=>{
    const ctx=ledgerInputs(state,history,today,rates);
    const quotes=[...ctx.prices,{symbol:p.symbol,price:1,currency:'CNY',source:'manual',date:start}];
    expect(createPeriodEvaluator(state.positions,state.accounts,rates,quotes,[],ctx,false,today)(start).change).toBe(-1455000);
  });

  it('跳过缺失项目时，对账明细给出原因且合计与统计一致',()=>{
    const missing={...other,id:'m',symbol:'00001'};
    const result=run({...state,positions:[p,missing]});
    expect(result.lines[1].issue).toContain('缺少期初 HKD 报价');
    expect(result.lines.filter(row=>!row.issue).reduce((n,row)=>n+row.gain,0)).toBe(result.year.change);
    expect(result.year.excluded).toHaveLength(1);
    const ctx=ledgerInputs(state,history,today,rates);
    const audit:PeriodLine[]=[];
    const displayOnly={...emptyRates(),references:{HKD:{rate:.85,source:'参考',date:start}}};
    expect(createPeriodEvaluator(state.positions,state.accounts,displayOnly,ctx.prices,[],ctx,false,today)(start,[],audit).change).toBeNaN();
    expect(audit[0].issue).toContain('缺少今日 HKD 汇率');
  });

  it('同代码旧交易无持仓编号且无法分配时，不重复结算或虚增现金收益',()=>{
    const t:Trade={id:'old',accountId:'a',symbol:p.symbol,name:p.name,assetType:'stock',type:'sell',
      quantity:1000,price:80,total:80000,settlementCny:68000,fees:10,executedAt:today,createdAt:today};
    const result=run({...state,trades:[t],accounts:[{...account,balance:67990}]});
    expect(result.year.change).toBeNaN();
    expect(result.lines.filter(row=>row.issue?.includes('未关联'))).toHaveLength(2);
  });

  it('闰年和年中分别对齐上年末，缺基准时不拿更晚的日期顶替',()=>{
    expect(historyStart('2024-12-31')).toBe('2023-12-31');
    const rows=['2023-12-31','2024-01-01','2024-05-31'].map((date,i)=>({date,remaining:-300+i*100,scope:'all',excluded:[]}));
    expect(netReturnSeries(rows,'2024-12-31','ytd').points.at(-1)?.value).toBe(-300);
    expect(netReturnSeries(rows,'2024-12-31',365).points.at(-1)?.value).toBe(-200);
    expect(netReturnSeries(rows.slice(1),'2024-06-30','ytd').points).toEqual([]);
    const mid='2026-06-30';
    const ctx=ledgerInputs(state,history,mid,rates);
    const observations=returnObservations(state.positions,state.accounts,rates,ctx,mid);
    expect(netReturnSeries(observations,mid,'ytd').points.at(-1)?.value).toBe(run().year.change);
  });
});
