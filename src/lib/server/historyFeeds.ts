import { isDay, normalizePoints, type Close, type HistoryKind, type Series } from '../marketHistory';

async function read(url:string, referer:string) {
  const response=await fetch(url,{headers:{Referer:referer,'User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(6500),cache:'no-store'});
  if (!response.ok) throw new Error('历史行情服务暂不可用');
  return response.text();
}

const cnMarket=(s:string)=>s.endsWith('.SH') || (!s.endsWith('.SZ') && /^[569]/.test(s))?'sh':'sz';
export function historyTickers(symbol:string) {
  if (/^\d{6}(?:\.(?:SH|SZ))?$/.test(symbol)) return [cnMarket(symbol)+symbol.slice(0,6)];
  if (/^(?:HK)?\d{1,5}(?:\.HK)?$/.test(symbol)) return ['hk'+symbol.replace(/^HK|\.HK$/g,'').padStart(5,'0')];
  if (/^[A-Z][A-Z.-]{0,9}$/.test(symbol)) return ['us'+symbol+'.OQ','us'+symbol+'.N','us'+symbol+'.A'];
  return [];
}

async function tencent(ticker:string,start:string,end:string):Promise<Close[]> {
  const url='https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param='+ticker+',day,'+start+','+end+',600,';
  const body=JSON.parse(await read(url,'https://gu.qq.com/'));
  const rows:string[][]=body.data?.[ticker]?.day ?? [];
  return rows.map(r=>({date:r[0],close:Number(r[2])}));
}

async function eastmoney(symbol:string,start:string,end:string) {
  const secid=(cnMarket(symbol)==='sh'?'1.':'0.')+symbol.slice(0,6);
  const url='https://push2his.eastmoney.com/api/qt/stock/kline/get?secid='+secid+
    '&klt=101&fqt=0&beg='+start.replaceAll('-','')+'&end='+end.replaceAll('-','')+
    '&lmt=5000&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58';
  const body=JSON.parse(await read(url,'https://quote.eastmoney.com/'));
  const lines:string[]=body.data?.klines ?? [];
  return lines.map(s=>{const row=s.split(',');return {date:row[0],close:Number(row[2])};});
}

async function fundNav(code:string) {
  const text=await read('https://fund.eastmoney.com/pingzhongdata/'+code+'.js','https://fund.eastmoney.com/');
  const match=text.match(/\bData_netWorthTrend\s*=\s*(\[[^;]+\])\s*;/);
  if (!match) return [];
  const rows:{x:number;y:number}[]=JSON.parse(match[1]);
  return rows.filter(r=>Number.isFinite(r.x)).map(r=>({
    date:new Date(r.x+8*3600000).toISOString().slice(0,10),close:Number(r.y),
  }));
}

async function fx(code:string,start:string,end:string) {
  const url='https://api.frankfurter.dev/v1/'+start+'..'+end+'?base='+code+'&symbols=CNY';
  const body=JSON.parse(await read(url,'https://frankfurter.dev/'));
  if (body.base!==code) return [];
  const rates:Record<string,{CNY:number}>=body.rates ?? {};
  return Object.entries(rates).map(([date,row])=>({date,close:Number(row.CNY)}));
}

export async function fetchSeries(kind:HistoryKind,symbol:string,start:string,end:string):Promise<Series> {
  const result:Series={kind,symbol,currency:'CNY',points:[],source:''};
  const attempt=async(source:string,loader:()=>Promise<Close[]>)=>{
    try {
      const rows=normalizePoints(await loader(),start,end);
      if (rows.length) {result.points=rows;result.source=source;}
    } catch { /* Fail independently per ticker, then try the next exchange or provider. */ }
    return result.points.length>0;
  };
  if (kind==='fx') {
    if (/^(HKD|USD|EUR|GBP|JPY)$/.test(symbol)) await attempt('Frankfurter 历史参考汇率',()=>fx(symbol,start,end));
  } else if (kind==='fund' && /^\d{6}(\.OF)?$/.test(symbol) && (symbol.endsWith('.OF') || !/^(5|1[568])/.test(symbol))) {
    await attempt('天天基金单位净值',()=>fundNav(symbol.slice(0,6)));
  } else {
    const tickers=historyTickers(symbol);
    const prefix=tickers[0]?.slice(0,2);
    result.currency=prefix==='hk'?'HKD':prefix==='us'?'USD':'CNY';
    if (prefix==='sh' || prefix==='sz') await attempt('东方财富收盘价',()=>eastmoney(symbol,start,end));
    if (!result.points.length) for (const ticker of tickers) {
      if (await attempt('腾讯证券收盘价',()=>tencent(ticker,start,end))) break;
    }
  }
  if (!result.points.length) result.error='无可核实的历史行情';
  return result;
}

const cache=new Map<string,{until:number;value:Promise<Series>}>();
export function cachedSeries(kind:HistoryKind,symbol:string,start:string,end:string) {
  if (!isDay(start)||!isDay(end)) throw new Error('日期无效');
  const key=[kind,symbol,start,end].join('/');
  const hit=cache.get(key);
  if (hit && hit.until>Date.now()) return hit.value;
  if (cache.size>=256) cache.delete(cache.keys().next().value!);
  const value=fetchSeries(kind,symbol,start,end).then(s=>{
    if (!s.points.length) cache.delete(key);
    return s;
  });
  cache.set(key,{until:Date.now()+900000,value});
  return value;
}
