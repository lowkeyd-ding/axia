import { describe, expect, it } from 'vitest';
import { ledgerInputs } from './ledgerInputs';
import { emptyRates } from './fx';
import { netReturnSeries, returnObservations } from './returnTrend';
import type { Account, Position, Trade, Transfer, Snapshot } from '@/types';
import type { MarketHistory } from './marketHistory';

const today = '2026-12-23';
const first = '2026-12-21';
const second = '2026-12-22';
const account:Account = {id:'a',name:'证券',currency:'CNY',balance:0,type:'securities',createdAt:first,updatedAt:today};
const position:Position = {
  id:'p',accountId:'a',name:'示例',symbol:'600519',quantity:10,avgCost:100,currentPrice:120,
  assetType:'stock',createdAt:first,buyDate:first,updatedAt:today,
};
const series = {symbol:position.symbol,kind:'stock',currency:'CNY',source:'test',
  points:[{date:second,close:110},{date:first,close:105}]} as const;
const history:MarketHistory = {'stock:600519':{...series,points:[...series.points]}};
const trade:Trade = {
  id:'buy',positionId:'p',accountId:'a',symbol:'600519',assetType:'stock',name:'示例',
  type:'buy',price:100,quantity:10,total:1000,fees:10,createdAt:first,executedAt:first,
};
const deposit:Transfer = {id:'d',fromAccountId:'external',toAccountId:'a',currency:'CNY',amount:5000,createdAt:second};
const blank = {accounts:[account],positions:[position],trades:[],lots:[],snapshots:[],transfers:[],cashAdjustments:[],priceSnapshots:[]};
function compute(overrides:Partial<Parameters<typeof ledgerInputs>[0]>={}, market=history, hkd=NaN) {
  const state = {...blank,...overrides};
  const rates = {...emptyRates(), HKD:hkd};
  const ctx = ledgerInputs(state,market,today,rates);
  return netReturnSeries(returnObservations(state.positions,state.accounts,rates,ctx,today),today,365);
}

describe('自动回算累计净收益',()=>{
  it('首次持仓和现金入金都不算收益，按买入前一日归零',()=>{
    const result = compute({accounts:[{...account,balance:5000}],transfers:[deposit],
      lots:[{id:'lot',positionId:'p',opening:true,quantity:10,remainingQuantity:10,price:100,fees:0,executedAt:first,createdAt:first}]});
    expect(result.points).toEqual([
      {date:'2026-12-20',value:0},{date:first,value:50},{date:second,value:100},{date:today,value:200},
    ]);
  });

  it('平仓后保留已实现收益，扣买卖费用，加股息，抵销取现',()=>{
    const sell:Trade = {...trade,id:'sale',type:'sell',executedAt:second,createdAt:second,total:1200,price:120,fees:5};
    const result = compute({positions:[],trades:[trade,sell],accounts:[{...account,balance:1090}],
      transfers:[{...deposit,fromAccountId:'a',toAccountId:'external',amount:100}],
      cashAdjustments:[{id:'dv',accountId:'a',symbol:'600519',amount:5,currency:'CNY',category:'dividend',occurredAt:second,createdAt:second}]});
    expect(result.points.map(p=>p.value)).toEqual([0,40,190,190]);
  });

  it('港股按当日历史汇率折算，当前汇率缺失不使用展示兜底',()=>{
    const hk = {...position,symbol:'00700',openingFx:.9};
    const market:MarketHistory = {
      'stock:00700':{...series,symbol:'00700',currency:'HKD',points:[...series.points]},
      'fx:HKD':{kind:'fx',symbol:'HKD',source:'test',currency:'CNY',points:[{date:second,close:.88},{date:first,close:.9}]},
    };
    expect(compute({positions:[hk]},market,.85).points.map(p=>p.value)).toEqual([0,45,68,120]);
    expect(compute({positions:[hk]},market).points).toEqual([]);
  });

  it('无报价的手录理财不拖累股票，不混用不同持仓的结果',()=>{
    const manual:Position = {...position,id:'m',name:'理财',assetType:'bank_wealth_management',symbol:'BANK',buyDate:'2024-01-01'};
    const result = compute({positions:[manual,position]});
    expect(result.excluded).toEqual(['理财']);
    expect(result.points.at(-1)?.value).toBe(200);
    expect(compute({positions:[manual]},{}).points).toEqual([]);
  });

  it('完整快照支持没有历史报价的日期，扣除之后的现金存入',()=>{
    const snapshot = {date:first,accountValues:[{accountId:'a',value:1050}],totalValue:1050} as Snapshot;
    const result = compute({positions:[{...position,buyDate:'2024-01-01'}],accounts:[{...account,balance:5000}],
      snapshots:[snapshot],transfers:[deposit]}, {});
    expect(result.points).toEqual([{date:first,value:0},{date:today,value:150}]);
  });

  it('切换区间重新归零，跳过同名但覆盖范围不同的日期',()=>{
    const rows = ['2026-11-01',first,second].map((date,i)=>({
      date,remaining:300-100*i,scope:i===2?'a':'b',excluded:['同名'],
    }));
    expect(netReturnSeries(rows,today,365).points.map(p=>p.value)).toEqual([0,100,300]);
    expect(netReturnSeries(rows,today,7).points.map(p=>p.value)).toEqual([0,200]);
    expect(netReturnSeries(rows,today,7).omitted).toBe(1);
  });
});
