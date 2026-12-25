import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, Position, Snapshot, Trade, Transfer } from '@/types';
import { computeAccountPnLRaw, computePositionPnLRaw } from '@/lib/hooks/usePnLStats';
import { portfolioBrief } from '@/lib/portfolioBrief';

const now='2026-12-23T04:00:00Z';
const rates={HKD:0.85,USD:7,EUR:8,JPY:0.05,GBP:9};
const account:Account={id:'a',name:'证券',type:'securities',balance:0,currency:'CNY',createdAt:'2024-01-01',updatedAt:now};
const valid:Position={id:'p',accountId:'a',assetType:'stock',symbol:'600519',name:'A 股',quantity:10,avgCost:80,
  currentPrice:120,buyDate:'2024-02-01',createdAt:'2024-02-01',updatedAt:now};
const manual:Position={...valid,id:'m',name:'手录理财',symbol:'BANK',assetType:'bank_wealth_management',currentPrice:500};
const prices=['2026-12-22','2026-11-30','2025-12-31'].map((date,i)=>({date,symbol:valid.symbol,price:[100,120,150][i],currency:'CNY'}));
const order:Trade={id:'order',symbol:manual.symbol,assetType:manual.assetType,accountId:'a',name:manual.name,positionId:manual.id,
  type:'sell',quantity:1,price:500,total:500,fees:10,createdAt:now,executedAt:now};
const compute=(p:Position[],quotes=prices)=>computeAccountPnLRaw('a',p,[account],rates,quotes);

describe('independent coverage per return period',()=>{
  beforeEach(()=>{vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date(now));});
  afterEach(()=>vi.useRealTimers());

  it('omits only missing intervals and restores hand-entered prices as soon as supplied',()=>{
    const quotes=prices.map(q=>({...q,symbol:manual.symbol,price:400}));
    const partial=compute([valid,manual],[...prices,quotes[1]]);
    expect(partial.daily).toEqual({change:200,changePercent:20,excluded:[manual.name]});
    expect(partial.monthly.change).toBe(1000);
    expect(partial.monthly.changePercent).toBeCloseTo(1000/5200*100);
    expect(partial.monthly.excluded).toBeUndefined();
    expect(partial.yearly).toEqual({change:-300,changePercent:-20,excluded:[manual.name]});
    expect(compute([valid,manual],[...prices,...quotes]).daily).toEqual({change:1200,changePercent:24});
  });

  it('retains zero and nonzero returns with no cash gain across all three periods',()=>{
    const skipped = [manual.name];
    expect(compute([valid,manual])).toEqual({
      daily:{change:200,changePercent:20,excluded:skipped},
      monthly:{change:0,changePercent:0,excluded:skipped},
      yearly:{change:-300,changePercent:-20,excluded:skipped},
    });
  });

  const roundTrip = (day:string, exit:number):Trade[] => {
    const row={...order,positionId:valid.id,assetType:valid.assetType,symbol:valid.symbol,
      name:valid.name,executedAt:day,createdAt:day,fees:0,quantity:10};
    return [{...row,id:'b',type:'buy',price:100,total:1000},
      {...row,id:'s',type:'sell',price:exit,total:exit*10}];
  };

  it('ignores an old closed holding and zero-amount records when all live quotes are missing',()=>{
    const rows=roundTrip('2025-01-02',100);
    const stats=computeAccountPnLRaw('a',[manual],[{...account,balance:1000}],rates,prices,rows,{
      cashAdjustments:[{id:'d',accountId:'a',symbol:valid.symbol,category:'dividend',
        currency:'CNY',amount:0,createdAt:now,occurredAt:now}],
    });
    for (const result of Object.values(stats)) {
      expect(result.change).toBeNaN();
      expect(result.changePercent).toBeNaN();
      expect(result.excluded).toEqual([manual.name]);
    }
  });

  it.each([100,120])('counts actual in-period cash flows even when sold flat at %s',exit=>{
    const gain=(exit-100)*10;
    const stats=computeAccountPnLRaw('a',[manual],[{...account,balance:1000+gain}],rates,prices,roundTrip(now,exit));
    for (const result of Object.values(stats)) {
      expect(result).toEqual({change:gain,changePercent:gain/10,excluded:[manual.name]});
    }
  });

  it('does not fabricate a return from idle cash when all quotes are missing',()=>{
    const all=computeAccountPnLRaw('a',[manual],[{...account,balance:1000}],rates);
    expect(all.daily.change).toBeNaN();
    expect(all.monthly.changePercent).toBeNaN();
    expect(computePositionPnLRaw(manual,[account],rates).yearly.change).toBeNaN();
    expect(compute([valid,manual]).monthly.change).toBe(0);
  });

  it.each([['buy',-510],['sell',490]] as const)('excludes %s proceeds, fees and linked dividend while retaining opening cash', (type,delta)=>{
    const balances=[{...account,balance:1000+delta+30}];
    const result=computeAccountPnLRaw('a',[valid,manual],balances,rates,prices,[{...order,type}],{
      cashAdjustments:[{id:'d',accountId:'a',symbol:manual.symbol,category:'dividend',currency:'CNY',amount:30,createdAt:now,occurredAt:now}],
    });
    expect(result.daily).toEqual({change:200,changePercent:10,excluded:[manual.name]});
  });

  it('does not count missing in-kind principal, and still subtracts ordinary cash deposits',()=>{
    const flow:Transfer={id:'opening',inKind:true,fromAccountId:'external',toAccountId:'a',amount:500,currency:'CNY',createdAt:now};
    const opening={...order,id:flow.id,type:'buy' as const,quantity:10,inKind:true,fees:0};
    const result=computeAccountPnLRaw('a',[valid,{...manual,currentPrice:0}],[{...account,balance:1000}],rates,prices,[opening],{
      transfers:[flow,{...flow,id:'cash',inKind:false,amount:1000}],
    });
    expect(result.daily).toEqual({change:200,changePercent:10,excluded:[manual.name]});
  });

  it('skips unknown opening shares, unavailable current FX and missing historic FX independently',()=>{
    const hk={...valid,id:'h',symbol:'00700',name:'港股'};
    const quotes=[...prices,{...prices[0],symbol:hk.symbol,currency:'HKD'}];
    const info=compute([valid,hk,{...manual,buyDate:undefined}],quotes);
    expect(info.daily).toEqual({change:200,changePercent:20,excluded:[hk.name,manual.name]});
    expect(computeAccountPnLRaw('a',[valid,hk],[account],{...rates,HKD:NaN},quotes).daily.change).toBe(200);
  });

  it('keeps complete snapshots and rebuilds from prices for incomplete snapshots',()=>{
    const snapshot={date:prices[0].date,accountValues:[{accountId:'a',value:5000}]} as Snapshot;
    const calc=(complete:boolean)=>computeAccountPnLRaw('a',[valid,manual],[account],rates,prices,[],{
      snapshots:[{...snapshot,dataQuality:{complete,issues:[]}}],
    });
    expect(calc(true).daily).toEqual({change:1200,changePercent:24});
    expect(calc(false).daily).toEqual({change:200,changePercent:20,excluded:[manual.name]});
  });

  it('uses a saved holding valuation if another position has no current price',()=>{
    const snapshot={date:prices[0].date,accountValues:[{accountId:'a',value:5000}],
      positionValues:[{positionId:manual.id,value:4000}]} as Snapshot;
    const {daily}=computeAccountPnLRaw('a',[{...valid,currentPrice:NaN},manual],[account],rates,[],[],{snapshots:[snapshot]});
    expect(daily).toEqual({change:1000,changePercent:25,excluded:[valid.name]});
  });

  it('keeps known holdings when cash cannot be valued',()=>{
    const {daily}=computeAccountPnLRaw('a',[valid],[{...account,currency:'HKD',balance:200}],rates,prices);
    expect(daily).toEqual({change:200,changePercent:20,excluded:['证券现金']});
  });

  it('tells the assistant when performance is partial without disclosing skipped names',()=>{
    const positions=[valid,manual];
    const {summary}=portfolioBrief({accounts:[account],positions,rates,allocation:[],pnl:compute(positions),missing:0,complete:true});
    expect(summary).toContain('跳过 1 项');
    expect(summary).not.toContain(manual.name);
  });
});
