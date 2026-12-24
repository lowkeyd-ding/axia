import {afterEach,describe,expect,it,vi} from 'vitest';
import type {Account,Position,Snapshot,Trade,Transfer} from '@/types';
import {getBusinessDate} from '@/lib/businessDate';
import {computeCashFlowAdjustedPerformance as adjusted,computeDailyMovement,computeAdvancedPerformance,openingFxEffect} from '@/lib/performance';
import {computeAccountPnLRaw} from '@/lib/hooks/usePnLStats';
import {buildSnapshotAtDate} from '@/lib/monthEndSnapshots';
import {parseSzseRatePage} from '@/lib/hkexRateClient';
import {parseBocHtml} from '@/lib/bocRateClient';
import {quantityAtDate} from '@/lib/returnEngine';
import {useAppStore} from '@/lib/store';
import {buildBenchmarkComparison,BENCHMARK_META} from '@/lib/benchmark';

const date='2026-12-23';
const stamp=date+'T02:30:00Z';
const account:Account={id:'a',name:'测试',type:'securities',balance:0,currency:'CNY',createdAt:'2025-01-01',updatedAt:stamp};
const position:Position={id:'p',name:'股票',accountId:'a',symbol:'601987',assetType:'stock',avgCost:10,currentPrice:12,quantity:100,buyDate:'2026-11-01',createdAt:'2026-11-01',updatedAt:stamp};
const rates={HKD:.85,USD:7,EUR:8,GBP:9,JPY:.05};
const price={symbol:position.symbol,price:10,date:'2026-11-30',currency:'CNY'};
const flow:Transfer={id:'t',fromAccountId:'external',toAccountId:'a',amount:10000,currency:'HKD',fxToCny:.85,createdAt:'2026-12-22T17:00:00Z'};
function snapshot(date:string,totalValue:number):Snapshot {
  return {id:date,date,totalValue,cash:totalValue,investments:0,allocations:[],accountValues:[],positionValues:[],
    dailyChange:0,dailyChangePercent:0,totalChange:0,totalChangePercent:0,createdAt:date+'T08:00:00Z'};
}
function trade(quantity:number,price:number,executedAt=stamp):Trade {
  return {id:executedAt,positionId:'p',accountId:'a',assetType:'stock',symbol:position.symbol,name:'测试',quantity:Math.abs(quantity),
    type:quantity>0?'buy':'sell',total:Math.abs(quantity)*price,price,fees:0,executedAt,createdAt:executedAt};
}
const first=trade(100,10,'2026-11-01');
afterEach(()=>vi.useRealTimers());

describe('人民币计价与外部资金',()=>{
  const pair=[snapshot('2026-12-22',10000),snapshot(date,18500)];
  it('凌晨按上海日界，港币纯入金不产生回报',()=>{
    expect(getBusinessDate(new Date(flow.createdAt))).toBe(date);
    expect(computeDailyMovement(pair,[flow])?.change).toBe(0);
    expect(computeAdvancedPerformance(pair,[flow])).toMatchObject({twrPercent:0,xirrPercent:0,complete:true});
  });
  it('同一天按实际快照时刻截断',()=>{
    const late={...flow,createdAt:date+'T10:00:00Z'};
    const middle={...pair[1],asOf:stamp,totalValue:10000};
    expect(adjusted([pair[0],middle],[late])?.cumulativeReturn).toBe(0);
    expect(adjusted([middle,snapshot('2026-12-24',18500)],[late])?.cumulativeReturn).toBe(0);
  });
  it('缺历史报价时不给出伪收益，同日已保存汇率可用于旧记录',()=>{
    const legacy={...flow,fxToCny:undefined};
    expect(adjusted(pair,[legacy])).toBeNull();
    expect(adjusted([pair[0],{...pair[1],fxToCny:{HKD:.85}}],[legacy])?.cumulativeReturn).toBe(0);
  });
  it('没有买卖时汇兑影响等于净损益',()=>{
    const points=[{...snapshot('2026-11-30',9000),exposure:{HKD:10000},fxToCny:{HKD:.90}},{...snapshot(date,8500),fxToCny:{HKD:.85}}];
    expect(openingFxEffect(points)).toBeCloseTo(-500);
    expect(adjusted(points,[])?.cumulativeReturn).toBe(-500);
  });
  it('缺价快照不能生成正式收益',()=>{
    expect(computeAdvancedPerformance([{...pair[0],dataQuality:{complete:false,issues:['缺价']}},pair[1]],[flow]).complete).toBe(false);
  });
  it('解析中行折算价与卖出价',()=>{
    expect(parseBocHtml('<table><tr><th>货币名称</th><th>现汇卖出价</th><th>中行折算价</th><th>发布日期</th></tr><tr><td>港币</td><td>85.79</td><td>85.63</td><td>2026/12/23</td></tr></table>')).toMatchObject({rate:.8579,reference:.8563});
  });
  it('只读取结算列',()=>{
    const table='<table><tr><th>日期</th><th>参考买入</th><th>参考卖出</th><th>结算买入</th><th>结算卖出</th></tr><tr><td>2025-01-03</td><td>0.81</td><td>0.89</td><td>0.85</td><td>0.86</td></tr></table>';
    expect(parseSzseRatePage(table,'2025-01-03')).toMatchObject({bid:.85,ask:.86});
    expect(parseSzseRatePage(table,'2025-01-02')).toBeNull();
  });
});

describe('持仓和历史回放',()=>{
  it.each([[100,300],[-50,150],[-100,100]])('持仓变化 %i 股后计算含已实现损益', (delta,pnl)=>{
    vi.useFakeTimers().setSystemTime(new Date(stamp));
    const held=delta===-100?[]:[{...position,quantity:100+delta}];
    const result=computeAccountPnLRaw('a',held,[account],rates,[price],[first,trade(delta,11)]);
    expect(result.monthly.change).toBe(pnl);
    if (held.length) expect(result.daily.change).toBeNaN();
  });
  it('手录股数加卖出记录',()=>{
    const held={...position,quantity:60};
    expect(quantityAtDate(held,[trade(-40,11)],date)).toBe(60);
    expect(quantityAtDate(held,[trade(-40,11)],price.date)).toBe(100);
  });
  it('清仓后保留上月资产，冲回后来收到的分红',()=>{
    const result=buildSnapshotAtDate({date:price.date,accounts:[{...account,balance:1200}],positions:[],trades:[first,trade(-100,11)],
      transfers:[],priceSnapshots:[price],fxRates:rates,cashAdjustments:[{id:'d',accountId:'a',category:'dividend',amount:100,currency:'CNY',occurredAt:stamp,createdAt:stamp}]});
    expect(result).toMatchObject({totalValue:1000,cash:0,dataQuality:{complete:true}});
  });
  it('不借用当前汇率或未来行情',()=>{
    const input={date:price.date,accounts:[{...account,balance:10000,currency:'HKD'}],positions:[],trades:[],transfers:[],priceSnapshots:[],fxRates:rates};
    expect(buildSnapshotAtDate(input)?.dataQuality.complete).toBe(false);
    expect(buildSnapshotAtDate({...input,historicalFx:{HKD:.9}})?.cash).toBe(9000);
    expect(buildSnapshotAtDate({...input,accounts:[account],positions:[position],priceSnapshots:[{...price,date}]})?.dataQuality.complete).toBe(false);
  });
  it('港股通按人民币清算，卖出后 FIFO 成本及撤销正确',()=>{
    useAppStore.setState({accounts:[{...account,balance:10000}],positions:[],trades:[],lots:[],economicEvents:[]});
    const run=(qty:number,px:number,day:string,settlementCny:number)=>useAppStore.getState().executeTrade({
      ...trade(qty,px,day),symbol:'00700',settlementCny,fees:1});
    run(10,20,'2026-12-02',170);
    run(10,10,'2026-12-01',85);
    const sale=run(-10,25,'2026-12-03',210);
    expect(sale.accountBalance).toBe(9952);
    expect(sale.position?.avgCost).toBeCloseTo(20+1/.85/10,3);
    expect(useAppStore.getState().deleteTrade(sale.trade!.id).success).toBe(true);
    expect(useAppStore.getState().positions[0].avgCost).toBeCloseTo(15+2/.85/20,3);
    expect(useAppStore.getState().accounts[0].balance).toBe(9743);
  });
  it('按首个共同日重新计算增长比例',()=>{
    const result=buildBenchmarkComparison({benchmark:{...BENCHMARK_META[0],currency:'CNY',historyComplete:true,series:[{date:'2026-12-22',value:100},{date,value:110}]},
      portfolioCurrency:'CNY',portfolioPoints:['2026-12-21','2026-12-22',date].map((date,i)=>({date,dateLabel:date,portfolio:[0,20,32][i]}))});
    expect(result?.points.at(-1)?.portfolio).toBe(10);
  });
});
