'use client';

import Link from 'next/link';
import { useState, useRef } from 'react';
import { formatCurrency } from '@/utils/format';
import { stress, type Brief } from '@/lib/portfolioBrief';
import Icon from './Icon';
import AssistantChat from './AssistantChat';

const share = (value:number,total:number) => (value*100/total).toFixed(1)+'%';

export default function PortfolioAssistant({brief}:{brief:Brief}) {
  const {top,total,fx,invested,scenarios,usable} = brief;
  const [online,setOnline] = useState(false);
  const [expanded,setExpanded] = useState(false);
  const chat = useRef<{fill:(text:string)=>void}>(null);
  const [index,setIndex] = useState(0);
  const [drop,setDrop] = useState(10);
  const test = stress(brief,index,drop);
  const lead = !usable ? '添加资产或补齐价格、汇率后，可查看配置分析。'
    : !top ? '当前只有账户余额，添加持仓后可分析集中度。'
    : top.name+' 占投资资产的 '+share(top.value,invested)+'，占总资产的 '+share(top.value,total)+'。';
  const local = expanded && usable;
  const prompt = '结合我的资产分布和目标，哪些风险值得优先关注？';
  return <section aria-label="资产配置助手" className="my-5 rounded-2xl border border-blue-100 bg-linear-to-br from-blue-50 via-white to-white px-5 py-5 shadow-sm sm:px-7">
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0 flex-1 basis-80">
        <div className="flex items-center gap-2">
          <svg width="23" height="23" viewBox="0 0 24 24" aria-hidden="true">
            <path fill="#168cd8" d="M10 3Q11.4 11 19 12.5Q11.4 14 10 22Q8.4 14 1 12.5Q8.4 11 10 3"/>
            <path fill="#67bfff" d="M18 0Q19 4.5 23 5.5Q19 6.5 18 11Q17 6.5 13 5.5Q17 4.5 18 0"/>
          </svg>
          <h2 className="text-lg font-semibold text-blue-900">资产配置助手</h2>
          <span className="rounded bg-blue-100 px-2 py-0.5 text-xs text-blue-800">{online?'DeepSeek 对话':'本地分析'}</span>
        </div>
        <p className="mt-2 text-sm leading-6 break-words text-zinc-800">
          {usable && top && top.value>invested*0.4 && <b className="mr-2 text-blue-800">持仓较集中</b>}
          {lead}
          {usable && fx.length>0 && fx[0][0]+' 资产占总资产的 '+share(fx[0][1],total)+'。'}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <Link href="/agent" className="flex items-center gap-1 text-sm text-blue-700">进入 AI 研究 <Icon name="external" size={15}/></Link>
        {usable && <button className="flex items-center gap-1 text-sm font-medium text-blue-700" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
          {expanded?'收起分析':'查看分析'}<span className={expanded?'-rotate-90':'rotate-90'}><Icon name="right" size={15}/></span>
        </button>}
      </div>
    </div>
    {local && <div className="mt-4 grid min-w-0 gap-6 border-t border-blue-100 pt-5 md:grid-cols-2">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold">主要持仓</h3>
        <p className="mt-1 text-xs leading-5 text-zinc-500">按总资产占比排序，显示前五项。持仓价差按当前汇率折算。</p>
        {brief.holdings.slice(0,5).map((h,i)=><div key={i} className="mt-3">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="truncate">{scenarios[i].alias} · {h.name}</span>
            <span>{share(h.value,total)}</span>
          </div>
          <div className="mt-1 flex items-center gap-3">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-blue-50"><div className="h-full rounded-full bg-blue-400" style={{width:share(h.value,total)}}/></div>
            <span className="text-xs text-zinc-600">价差 {formatCurrency(h.gain,'CNY',{showSign:true})}</span>
          </div>
        </div>)}
        {!top && <p className="my-3 text-sm">暂无持仓</p>}
        <p className="mt-4 text-xs leading-5 text-zinc-500">外币敞口（含现金）　{fx.map(([code,value])=>code+' '+share(value,total)).join(' · ') || '无'}</p>
        <button className="mt-4 text-sm text-blue-700" onClick={()=>chat.current?.fill(prompt)}>讨论配置目标 →</button>
      </div>
      {test && <div className="min-w-0 rounded-xl bg-blue-50 p-4">
        <div className="flex items-center justify-between gap-2 text-sm">
          <h3 className="shrink-0 font-semibold">压力测试</h3>
          <select aria-label="测试对象" className="max-w-[65%] truncate rounded-lg border border-blue-100 bg-white px-2 py-1.5" value={index} onChange={e=>setIndex(Number(e.target.value))}>
            {scenarios.map((s,i)=><option key={i} value={i}>{s.label}</option>)}
          </select>
        </div>
        <label className="mt-4 block text-sm">假设下跌 <strong className="text-blue-800">{drop}%</strong>
          <input className="mt-3 block w-full accent-blue-600" type="range" min="1" max="50" value={drop} onChange={e=>setDrop(Number(e.target.value))}/>
        </label>
        <div className="mt-4 flex flex-wrap justify-between gap-1 text-sm" aria-live="polite">
          总资产变动 <b className="break-all">{formatCurrency(test.change)}（{test.impact.toFixed(2)}%）</b>
        </div>
        <p className="mt-2 text-xs text-zinc-500">假设其余价格和汇率不变。不修改账本。</p>
        <button onClick={()=>chat.current?.fill('请解释这个压力测试的结果，有哪些分散风险的思路？')} className="mt-4 text-sm text-blue-700">解读情景 →</button>
      </div>}
    </div>}
    <AssistantChat onStatus={setOnline} ref={chat} brief={brief} scenario={local ? test?.description : undefined}/>
  </section>;
}
