import { hkQuoteTime } from './hkQuoteTime';
import symbols from '@/data/symbols.json';
import type { Brief } from './portfolioBrief';
import { getBusinessDate, ledgerDate, shiftDate } from './businessDate';
import { inferCurrencyFromSymbol } from './fx';
import { normalizePoints, type Series } from './marketHistory';
import type { PriceData } from './priceApi';

export type StockFocus = { symbol:string; title:string };
export type StockFacts = { title:string; lines:string[]; context:string; priced:boolean };

import { stockCode } from './stockCode';
export { stockCode };

function aliases(raw:string) {
  const name=raw.normalize('NFKC').trim().toUpperCase().replace(/[-－](SW|W|S|B|R)$/,'');
  return [name,name.replace(/(控股|集团|股份有限公司)$/,'')].filter(s=>s.length>=2);
}

const names:Record<string,string[]> = {
  '03690':['MEITUAN','美團'], '00700':['TENCENT','騰訊'], '600519':['茅台'],
  '09988':['阿里'], AAPL:['苹果'], TSLA:['特斯拉'], NVDA:['英伟达'], MSFT:['微软'],
};

// Never forward custom ledger labels. Only a public catalog name or the queried code is used.
export function focusStocks(question:string,brief:Brief,previous:StockFocus[]=[]):StockFocus[] {
  const q=question.normalize('NFKC').trim().toUpperCase();
  if (!q) return [];
  const catalog=new Map(symbols.stocks.map(s=>[s.symbol,s.name]));
  const held=new Map(brief.holdings.filter(h=>h.type==='stock').map(h=>[stockCode(h.symbol),h.name]));
  const codes=new Set<string>();
  for (const match of q.matchAll(/(?:^|[^A-Z0-9])((?:HK)?\d{1,6}(?:\.HK|\.SH|\.SZ)?|[A-Z]{1,5})(?![A-Z0-9])/g)) {
    const raw=match[1], symbol=stockCode(raw);
    if (/^\d+$/.test(raw) && /^(?:[元万亿年月日%]|股(?!价|票))/.test(q.slice(match.index+match[0].length))) continue;
    if ((catalog.has(symbol)||held.has(symbol)) && (!/^\d{1,4}$/.test(raw) ||
        (raw.length===4 && /港股|股价|行情|分析|走势/.test(q)))) codes.add(symbol);
  }
  const candidates=new Map<string,Set<string>>();
  for (const symbol of new Set([...catalog.keys(),...held.keys()])) {
    if (!/^(?:\d{5,6}|[A-Z]{1,5})$/.test(symbol)) continue;
    const variants=[...aliases(catalog.get(symbol) ?? ''),...aliases(held.get(symbol) ?? ''),...(names[symbol] ?? [])];
    for (const name of variants) {
      if (!q.includes(name)) continue;
      const matches=candidates.get(name) ?? new Set<string>();
      matches.add(symbol);
      candidates.set(name,matches);
    }
  }
  for (const [,matches] of [...candidates].sort(([a],[b])=>q.indexOf(a)-q.indexOf(b))) {
    if ([...matches].some(s=>codes.has(s))) continue;
    const preferred=[...matches].filter(s=>held.has(s));
    if (matches.size===1) codes.add([...matches][0]);
    else if (preferred.length===1) codes.add(preferred[0]);
  }
  if (!codes.size && !candidates.size && previous.length && /^(它|这只|该股|这支|那它|那这只|这两只|如果它|再看它|近[一二三五十\d]|最近[一二三五十\d]|昨天呢|今天呢|本月呢|今年呢)/.test(q)) return previous;
  return [...codes].slice(0,3).map(symbol=>({symbol,title:catalog.has(symbol)?catalog.get(symbol)+'（'+symbol+'）':symbol}));
}

export function holdingNote(stock:StockFocus,brief:Brief) {
  if (!brief.usable) return '';
  const value=brief.holdings.reduce((sum,h)=>h.type==='stock' && stockCode(h.symbol)===stock.symbol ? sum+h.value : sum,0);
  if (value<=0 || brief.invested<=0) return '';
  return '按账本估值，该股占投资资产 '+(100*value/brief.invested).toFixed(2)+'%，占总资产 '+(100*value/brief.total).toFixed(2)+'%。';
}

const change=(p:number,base:number)=> ((p/base-1)*100).toFixed(2)+'%';
const positive=(n:unknown):n is number=>typeof n==='number' && Number.isFinite(n) && n>0;

export function stockFacts(stock:StockFocus,brief:Brief,today:string,quote?:PriceData,series?:Series):StockFacts {
  const {symbol,title}=stock;
  const currency=inferCurrencyFromSymbol(symbol);
  const lines:string[]=[];
  const time=quote?.observedAt || quote?.timestamp || '';
  const day=ledgerDate(time.replaceAll('/','-').split(' ')[0]);
  const points=series?.kind==='stock' && series.symbol===symbol && series.currency===currency && Array.isArray(series.points)
    ? normalizePoints(series.points,shiftDate(today,-70),shiftDate(today,-1)) : [];
  const last=points[0];
  const current=quote && quote.symbol===symbol && positive(quote.price) && quote.source==='realtime' &&
    !['stale','estimate'].includes(quote.dataTier ?? '') && quote.valid!==false && day && day<=today &&
    day>=shiftDate(today,-14) && (!last || day>=last.date);
  if (current) {
    const cached=day<today || quote.dataTier==='cached';
    const source=quote.sourceLabel || '行情接口';
    const observed=Date.parse(time.includes(' ') ? time.replaceAll('/','-').replace(' ','T')+'+08:00' : time);
    const older=Number.isFinite(observed) && Date.now()-observed>=15*60000;
    const timing=hkQuoteTime({symbol,assetType:'stock',quote:{source,timestamp:time,tier:quote.dataTier || 'realtime'}},Date.now());
    lines.push((cached?'上次报价 ':older?'较早报价 ':'报价 ')+quote.price+' '+currency+' · '+time+' · '+source+(timing?' · '+timing.label:''));
    if (positive(quote.prevClose) && !cached) lines.push('昨收 '+quote.prevClose+'，较昨收 '+change(quote.price,quote.prevClose));
    if (positive(quote.low) && positive(quote.high) && quote.low<=quote.price && quote.high>=quote.price)
      lines.push('报价日区间 '+quote.low+'–'+quote.high+' '+currency);
  } else lines.push('未取得有效的最新报价。');
  if (last) {
    lines.push('最近可用收盘 '+last.close+' '+currency+' · '+last.date+' · '+series!.source);
    for (const n of [5,20]) {
      const from=points[n];
      if (from) lines.push('近 '+n+' 个交易日收盘涨跌 '+change(last.close,from.close)+'（'+from.date+' 至 '+last.date+'，未复权）');
    }
    if (last.date<shiftDate(today,-7)) lines.push('历史数据较旧，不能代表当前走势。');
  } else lines.push('未取得历史收盘序列。');
  const context=[title+'，币种 '+currency,...lines,holdingNote(stock,brief)].filter(Boolean).join('\n');
  return {title,lines,context,priced:!!current||!!last};
}

async function read(url:string,signal:AbortSignal) {
  try {
    const response=await fetch(url,{signal,cache:'no-store'});
    if (response.ok) return await response.json();
  } catch { /* One unavailable feed must not erase the other. */ }
}

export async function loadStockFacts(stocks:StockFocus[],brief:Brief,signal:AbortSignal) {
  const today=getBusinessDate();
  const codes=stocks.map(s=>s.symbol).join(',');
  const params=new URLSearchParams({kind:'stock',symbols:codes,start:shiftDate(today,-70),end:shiftDate(today,-1)});
  const bounded=AbortSignal.any([signal,AbortSignal.timeout(12000)]);
  const [quotes,history]=await Promise.all([
    read('/api/price?symbols='+encodeURIComponent(codes),bounded),
    read('/api/history?'+params,bounded),
  ]);
  return stocks.map(s=>stockFacts(s,brief,today,
    Array.isArray(quotes?.prices) ? quotes.prices.find((q:PriceData)=>q.symbol===s.symbol) : undefined,
    Array.isArray(history?.results) ? history.results.find((r:Series)=>r.symbol===s.symbol) : undefined));
}
