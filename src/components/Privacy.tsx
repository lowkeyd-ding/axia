'use client';

import {useSyncExternalStore, type ReactNode} from 'react';
import {usePathname} from 'next/navigation';
import {useAppStore} from '@/lib/store';
import Icon from '@/components/Icon';

const key='axia-hide-amounts';
const change='axia-privacy-change';
let memory=false;
function subscribe(callback:()=>void) {
  window.addEventListener('storage',callback);
  window.addEventListener(change,callback);
  return ()=>{window.removeEventListener('storage',callback);window.removeEventListener(change,callback);};
}
function read() {
  try {return localStorage.getItem(key)==='1';} catch {return memory;}
}
export function usePrivacy() {
  const masked=useSyncExternalStore(subscribe,read,()=>true);
  const setMasked=(value:boolean)=>{
    memory=value;
    try {localStorage.setItem(key,value?'1':'0');} catch { /* private window */ }
    window.dispatchEvent(new Event(change));
  };
  return {masked,setMasked};
}

export function PrivacyButton() {
  const {masked,setMasked}=usePrivacy();
  return <button aria-label={masked?'显示全站金额':'隐藏全站金额'} title={masked?'显示全站金额':'隐藏全站金额'} onClick={()=>setMasked(!masked)}>
    <Icon name={masked?'hidden':'eye'}/>
  </button>;
}

// Do not mount financial details, editable values or chart tooltips behind a visual blur.
export function PrivacyBoundary({children}:{children:ReactNode}) {
  const path=usePathname();
  const {masked,setMasked}=usePrivacy();
  const {accounts,positions,trades,snapshots}=useAppStore();
  if (!masked || !/^\/(accounts|positions|trades|snapshots)(\/|$)/.test(path)) return children;
  const [title,items]:[string,string[]]=path==='/accounts'?['账户',accounts.map(a=>a.name)]:
    path==='/trades'?['交易',trades.map(t=>t.name)]:
    path==='/snapshots'?['快照',snapshots.map(s=>s.date)]:['持仓',positions.map(p=>p.name)];
  return <main className="mx-auto max-w-3xl p-5">
    <div className="my-4 flex flex-wrap items-center justify-between gap-4">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <button onClick={()=>setMasked(false)} className="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white">显示金额并继续</button>
    </div>
    <p className="mb-4 rounded-xl bg-blue-50 p-4 text-sm text-blue-800">已隐藏全站金额、数量和收益。恢复显示后可查看详情或编辑。</p>
    <div className="divide-y divide-zinc-100 rounded-xl bg-white px-5">
      {items.map((name,i)=><div className="flex justify-between gap-4 py-4" key={i}><span className="truncate">{name}</span><span>••••</span></div>)}
    </div>
  </main>;
}
