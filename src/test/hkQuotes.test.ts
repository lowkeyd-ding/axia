// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/price/route';
import { newestHKQuote } from '@/lib/server/spotQuotes';
import { historicalPrice } from '@/lib/returnEngine';

const now = Date.parse('2026-12-30T10:30:00+08:00');
const tencent = (symbol:string, time:string) => 'v_hk'+symbol+'="'+
  ['1','HK',symbol,101,100,100,10,...Array(23).fill(''),'2026/12/30 '+time].join('~')+'";';
const sina = (symbol:string, time:string) => 'var hq_str_hk'+symbol+'="'+
  ['HK','HK',100,100,106,99,102,2,2,0,0,1000,10,0,0,0,0,'2026/12/30',time].join(',')+'";';
const east = (symbol:string, seconds:number) => ({f43:103000,f59:3,f60:100000,f57:symbol,f86:now/1000-seconds,f107:116});
const request = (codes:string) => GET(new NextRequest('https://test.local/api/price?symbols='+codes));
beforeEach(()=>{vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(now);});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});

it('starts all sources together, groups aliases, chooses the newest time per stock and keeps its own price',async()=>{
  const pending = new Map<string,(response:Response)=>void>();
  vi.stubGlobal('fetch',vi.fn((url:string)=>new Promise<Response>(resolve=>pending.set(url,resolve))));
  const job=request('HK00005,5,00941,00700');
  expect(pending.size).toBe(5);
  for (const [url,resolve] of [...pending].reverse()) {
    if (url.includes('gtimg')) resolve(new Response(tencent('00005','10:29:54')+tencent('00941','10:14:58')+tencent('00700','10:14:58')));
    else if (url.includes('sinajs')) resolve(new Response(sina('00005','10:15')+sina('00941','10:22')+sina('00700','10:15')));
    else {
      const symbol=new URL(url).searchParams.get('secid')!.slice(4);
      resolve(Response.json({data:east(symbol,symbol==='00700'?2:900)}));
    }
  }
  const response=await job;
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect((await response.json()).prices).toMatchObject([
    {symbol:'00005',price:101,sourceLabel:'腾讯证券',dataTier:'realtime'},
    {symbol:'00941',price:102,sourceLabel:'新浪财经 · 港股',dataTier:'delayed',timestamp:'2026-12-30T10:22+08:00'},
    {symbol:'00700',price:103,sourceLabel:'东方财富',dataTier:'realtime',timestamp:'2026-12-30T02:29:58.000Z'},
  ]);
});

it('discards future dates, missing timestamps, incorrect markets and codes; a timeout does not erase other rows',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
    if (url.includes('gtimg')) return new Response(tencent('00005','10:15:00')+tencent('00941','10:30:01'));
    if (url.includes('sinajs')) return new Response(sina('00005','')+sina('00941','10:31')+sina('00700','10:29'));
    if (url.includes('116.00005')) return Response.json({data:{...east('00005',0),f86:undefined}});
    if (url.includes('116.00941')) return Response.json({data:{...east('00941',1),f107:1}});
    if (url.includes('116.00700')) throw new Error('timeout');
    return Response.json({data:east('00005',1)});
  }));
  const data=await (await request('00005,00941,00700,00001')).json();
  expect(data.prices).toMatchObject([{symbol:'00005',price:101,dataTier:'delayed'},{symbol:'00700',price:102}]);
  expect(data.errors).toHaveLength(2);
});

it('does not prefer a previous close over a valid trade or use intraday delayed quotes as historical closes',()=>{
  const row={symbol:'00005',price:101,change:1,changePercent:1,prevClose:100,source:'realtime' as const,timestamp:'2026-12-30T10:15:00+08:00'};
  const cached={...row,dataTier:'cached' as const,price:100,timestamp:'2026-12-30T10:29:59+08:00'};
  expect(newestHKQuote(row.symbol,[cached,row,cached])?.price).toBe(101);
  expect(newestHKQuote(row.symbol,[{...row,price:0},{...row,timestamp:''}])).toBeUndefined();
  expect(historicalPrice({symbol:row.symbol,assetType:'stock'},'2026-12-30',[
    {symbol:row.symbol,price:101,currency:'HKD',date:'2026-12-30',dataTier:'delayed'}])).toBeUndefined();
});
