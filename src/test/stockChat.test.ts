import { afterEach, expect, it, vi } from 'vitest';
import { focusStocks, stockFacts, holdingNote, loadStockFacts } from '@/lib/stockChat';
import type { Brief } from '@/lib/portfolioBrief';
import type { PriceData } from '@/lib/priceApi';
import type { Series } from '@/lib/marketHistory';
import { shiftDate } from '@/lib/businessDate';

const today='2026-12-24';
const brief={
  usable:true, total:10000, invested:9900,
  holdings:[
    {symbol:'00700',name:'腾讯控股',type:'stock',value:6000,gain:30},
    {symbol:'03690',name:'私人备注',type:'stock',value:2900,gain:600},
    {symbol:'3690.HK',name:'美团－Ｗ',type:'stock',value:1000,gain:200},
  ],
} as Brief;
const stock={symbol:'03690',title:'美团-W（03690）'};
const quote:PriceData={symbol:'03690',price:71.15,prevClose:70.95,change:.2,changePercent:.28,
  timestamp:today+' 10:25',source:'realtime',sourceLabel:'新浪财经 · 港股',high:71.25,low:70.05};
const history:Series={kind:'stock',symbol:'03690',currency:'HKD',source:'测试收盘价',
  points:Array.from({length:21},(_,i)=>({date:shiftDate(today,-1-i),close:100-i}))};
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
it.each(['美团股价分析','美团-W','美团－Ｗ','03690','HK03690','3690.HK','3690股价分析','美團走勢','Meituan'])('resolves %s without exposing a ledger label',q=>{
  expect(focusStocks(q,brief)).toEqual([stock]);
});
it('distinguishes other securities, multiple symbols, follow-ups and ordinary portfolio questions',()=>{
  expect(focusStocks('美团和腾讯对比',brief).map(s=>s.symbol)).toEqual(['03690','00700']);
  expect(focusStocks('它最近怎么样',brief,[stock])).toEqual([stock]);
  expect(focusStocks('600519',brief)[0].symbol).toBe('600519');
  expect(focusStocks('AAPL股价',brief)[0].symbol).toBe('AAPL');
  expect(focusStocks('如果有3690元，如何分析持仓集中度？',brief,[stock])).toEqual([]);
  expect(focusStocks('我的收益表现',brief,[stock])).toEqual([]);
  expect(focusStocks('美团股价分析',{...brief,holdings:[]})).toEqual([stock]);
  expect(holdingNote(stock,{...brief,holdings:[]})).toBe('');
});
it('does not guess between listings with the same name',()=>{
  expect(focusStocks('中国银行股价',brief)).toEqual([]);
  expect(focusStocks('中国银行 03988',brief).map(s=>s.symbol)).toEqual(['03988']);
});
it('contains time, currency, provenance, dated price changes and only the requested allocation',()=>{
  const f=stockFacts(stock,brief,today,quote,history);
  expect(f.context).toContain('71.15 HKD · 2026-12-24 10:25 · 新浪财经');
  expect(f.context).toContain('较昨收 0.28%');
  expect(f.context).toContain('近 5 个交易日收盘涨跌 5.26%');
  expect(f.context).toContain('近 20 个交易日收盘涨跌 25.00%');
  expect(f.context).toContain('占总资产 39.00%');
  expect(f.context).not.toMatch(/私人备注|00700|腾讯|持仓 A|10000|2900/);
});
it('never presents an estimate, a future quote, or mismatched or stale data as a fresh price',()=>{
  for (const bad of [{...quote,source:'manual' as const},{...quote,timestamp:'2026-12-25'}, {...quote,price:0},
    {...quote,symbol:'00700'},{...quote,dataTier:'stale' as const}]) {
    expect(stockFacts(stock,brief,today,bad,{...history,currency:'USD'}).priced).toBe(false);
  }
  const data=stockFacts(stock,brief,today,undefined,history);
  expect(data.priced).toBe(true);
  expect(data.context).toContain('未取得有效的最新报价');
  expect(data.context).toContain('最近可用收盘 100 HKD');
});
it('fetches both feeds without sending a question or any other holding',async()=>{
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date(today+'T04:00:00Z'));
  const mock=vi.fn().mockResolvedValueOnce(Response.json({prices:[quote]})).mockRejectedValueOnce(Error());
  vi.stubGlobal('fetch',mock);
  const result=await loadStockFacts([stock],brief,new AbortController().signal);
  expect(result[0].context).toContain('71.15 HKD');
  expect(mock.mock.calls).toHaveLength(2);
  expect(mock.mock.calls[0][0]).toBe('/api/price?symbols=03690');
  expect(mock.mock.calls[1][0]).toContain('kind=stock&symbols=03690');
  expect(JSON.stringify(mock.mock.calls)).not.toContain('00700');
});
