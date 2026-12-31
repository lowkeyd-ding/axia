'use client';

import { createContext,useContext,useEffect,useMemo,useState,type ReactNode } from 'react';
import { useAppStore } from '@/lib/store';
import { useFxRates } from '@/lib/hooks/useFxRates';
import { getBusinessDate,ledgerDate,shiftDate } from '@/lib/businessDate';
import { getPositionCurrency } from '@/lib/fx';
import { closeAt,historyKey,historyStart,normalizePoints,periodEnds,type MarketHistory,type Series } from '@/lib/marketHistory';
import { ledgerInputs } from '@/lib/ledgerInputs';

const HistoryContext=createContext<{history:MarketHistory;loading:boolean;retry:()=>void;missing:string[];today:string}>({
  history:{},loading:false,retry:()=>{},missing:[],today:'',
});
const prefix='axia-closes-v1/';
const maxAge=6*3600_000;

export function MarketProvider({children}:{children:ReactNode}) {
  const {positions,accounts,trades}=useAppStore();
  const [today,setToday]=useState(()=>getBusinessDate());
  const [revision,setRevision]=useState(0);
  const [data,setData]=useState<{history:MarketHistory;loading:boolean;missing:string[]}>({history:{},loading:false,missing:[]});
  const request=useMemo(()=>{
    const keys=new Set<string>();
    function currency(code:string) { if (/^(USD|HKD|EUR|JPY|GBP)$/.test(code)) keys.add(historyKey('fx',code)); }
    accounts.forEach(a=>currency(a.currency));
    const start=historyStart(today);
    for (const p of [...positions,...trades.filter(t=>ledgerDate(t.executedAt)>=start)]) {
      currency(getPositionCurrency(p.symbol,p.assetType,'currency' in p?p.currency:undefined,accounts.find(a=>a.id===p.accountId)?.currency || 'CNY'));
      if (p.assetType!=='stock' && p.assetType!=='fund') continue;
      if (!/^[a-zA-Z0-9.-]{1,16}$/.test(p.symbol)) continue;
      keys.add(historyKey(p.assetType,p.symbol));
    }
    return [...keys].sort().join(',');
  },[accounts,trades,positions,today]);
  useEffect(()=>{
    const check=()=>setToday(getBusinessDate());
    const timer=setInterval(check,60000);
    document.addEventListener('visibilitychange',check);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',check);};
  },[]);
  useEffect(()=>{
    const controller=new AbortController();
    // Trailing year plus the same 14-day holiday lookback used by historicalPrice.
    const end=periodEnds(today)[0],start=shiftDate(historyStart(today),-14);
    const result:MarketHistory={};
    const keys=request?request.split(','):[];
    const pending:string[]=[];
    const missing:string[]=[];
    function update(loading:boolean) {
      if (!controller.signal.aborted) setData({history:{...result},loading,missing:[...missing]});
    }
    async function load() {
      await Promise.resolve();
      for (const key of keys) {
        try {
          const entry=JSON.parse(localStorage.getItem(prefix+key) || 'null');
          if (entry?.series && historyKey(entry.series.kind,entry.series.symbol)===key && entry.end===end && entry.start===start) {
            const points=normalizePoints(entry.series.points,start,end);
            if (points.length) {
              result[key]={...entry.series,points};
              if (!revision && Date.now()-entry.saved<maxAge) continue;
            }
          }
        } catch { /* Ignore unreadable caches. */ }
        pending.push(key);
      }
      update(pending.length>0);
      const batches:string[][]=[];
      for (const kind of ['stock','fund','fx']) {
        const group=pending.filter(k=>k.startsWith(kind+':'));
        for (let i=0;i<group.length;i+=6) batches.push(group.slice(i,i+6));
      }
      async function worker() {
        while (batches.length && !controller.signal.aborted) {
          const batch=batches.shift()!;
          const kind=batch[0].split(':')[0];
          const symbols=batch.map(key=>key.split(':')[1]).join(',');
          try {
            const response=await fetch('/api/history?'+new URLSearchParams({symbols,kind,start,end}),{
              signal:AbortSignal.any?.([controller.signal,AbortSignal.timeout(24000)]) ?? controller.signal,
            });
            if (!response.ok) throw Error();
            const rows:Series[]=(await response.json()).results;
            if (controller.signal.aborted) return;
            for (const row of rows) {
              const key=historyKey(row.kind,row.symbol);
              if (!batch.includes(key)) continue;
              const points=normalizePoints(row.points,start,end);
              if (!points.length) continue;
              const series={...row,points};
              result[key]=series;
              try {localStorage.setItem(prefix+key,JSON.stringify({series,start,end,saved:Date.now()}));} catch { /* Keep working in memory. */ }
            }
          } catch { /* Keep other symbols usable on partial source failures. */ }
          for (const key of batch) if (!result[key]) missing.push(key.split(':')[1]);
          update(true);
        }
      }
      await Promise.all([worker(),worker()]);
      update(false);
    }
    void load();
    return ()=>controller.abort();
  },[today,request,revision]);
  return <HistoryContext.Provider value={{...data,today,retry:()=>setRevision(n=>n+1)}}>{children}</HistoryContext.Provider>;
}

export function useHistoryStatus() {
  const {loading,today}=useContext(HistoryContext);
  return {loading,today};
}

export function useValuation() {
  const state=useAppStore();
  const {history,today}=useContext(HistoryContext);
  const {rates}=useFxRates();
  return useMemo(()=>ledgerInputs(state,history,today,rates),[state,history,today,rates]);
}

export function HistoryStatus() {
  const {history,loading,retry,missing,today}=useContext(HistoryContext);
  const rows=Object.values(history);
  if (!loading && !rows.length && !missing.length) return null;
  return <div className="my-3 min-w-0 max-w-full break-words text-xs leading-5 text-zinc-500">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span role="status">{loading?'正在补齐历史行情…':missing.length?'暂缺历史行情 · '+missing.join('、'):'已载入历史行情 · '+rows.length+' 项'}</span>
      <button className="text-blue-600 disabled:opacity-50" disabled={loading} onClick={retry}>重新获取</button>
    </div>
    {!!rows.length && <details className="mt-1 min-w-0"><summary className="cursor-pointer text-blue-700">核对昨收、上月末和上年末</summary>
      <p className="mt-2">休市时向前查找，最多回看 14 个自然日。手工核实的汇率和已存账户快照优先。历史外汇参考价与当日银行估值可能有差异。</p>
      <div className="max-w-full overflow-x-auto"><table className="w-full whitespace-nowrap text-left text-[11px] sm:text-xs">
        <thead><tr><th>标的</th><th>昨收</th><th>上月末</th><th>上年末</th></tr></thead>
        <tbody>{rows.map(r=><tr key={historyKey(r.kind,r.symbol)} className="border-t border-zinc-100">
          <td className="py-2 pr-3">{r.symbol}<br/>{r.source}</td>
          {periodEnds(today).map((date,i)=>{const point=closeAt(r,date);return <td className="pr-3" key={i}>{point?<>{point.close}<br/>{point.date}</>:'—'}</td>})}
        </tr>)}</tbody>
      </table></div>
    </details>}
  </div>;
}
