'use client';

import Link from 'next/link';
import {useEffect,useRef,useState,useImperativeHandle,type Ref} from 'react';
import { useAuth } from './AuthProvider';
import { loadStockFacts, type StockFacts } from '@/lib/stockChat';
import type { Brief } from '@/lib/portfolioBrief';
import { researchFocus, ledgerContext, recentHistory, portfolioStocks, buildContext, type Turn } from '@/lib/researchContext';
import { askAssistant,readThreads,saveThreads } from '@/lib/agentClient';
import { localAnswer } from '@/lib/localResearch';
import { AnswerText,Message } from './ResearchAnswer';
import Icon from './Icon';

type Props = {full?:boolean;onStatus?:(ready:boolean)=>void;brief:Brief;scenario?:string;ref?:Ref<{fill:(text:string)=>void}>};
export default function AssistantChat({brief,scenario,full=false,ref,onStatus}:Props) {
  const {user}=useAuth();
  const key='axia-research-v2-'+(user?.id||'local');
  const [threads,setThreads]=useState(()=>readThreads(key));
  const [active,setActive]=useState(()=>{try{return sessionStorage.getItem(key+'-active')||'';}catch{return '';}});
  const [available,setAvailable]=useState<boolean>();
  function enabled(name:string) {
    try { return localStorage.getItem(key+name)!=='off'; } catch { return true; }
  }
  function persist(name:string,value:boolean) {
    try { localStorage.setItem(key+name,value?'on':'off'); } catch { /* session only */ }
  }
  const [web,setWeb]=useState(()=>enabled('-web'));
  const [deep,setDeep]=useState(false);
  const [share,setShare]=useState(()=>enabled('-share'));
  const [menu,setMenu]=useState(false);
  const [collapsed,setCollapsed]=useState(false);
  const [preview,setPreview]=useState(false);
  const [question,setQuestion]=useState('');
  const [stage,setStage]=useState('');
  const [partial,setPartial]=useState('');
  const [error,setError]=useState('');
  const [storageError,setStorageError]=useState(false);
  const pending=useRef<AbortController|null>(null);
  const input=useRef<HTMLTextAreaElement>(null);
  const log=useRef<HTMLDivElement>(null);
  const follow=useRef(true);
  const current=threads.find(t=>t.id===active);
  const turns=current?.turns ?? [];
  const hasChat=!!turns.length || !!stage;
  const busy=!!stage;
  const holdings=portfolioStocks(brief);
  const leader=share && holdings.length ? holdings[0].title : '美团';
  const prompts=[
    {icon:'chart',title:'公司研究',q:'影响'+leader+'后续走势的主要因素有哪些？结合最新财报和竞争格局分析。'},
    {icon:'layers',title:'组合诊断',q:'结合我的主要持仓和近期公告，哪些变化对我的组合影响最大？'},
    {icon:'globe',title:'市场动态',q:'最近有哪些宏观与行业变化值得关注？分析对我持仓的传导路径。'},
  ] as const;
  const stocks=share ? researchFocus(question,brief,turns.at(-1)) : [];
  const note=share ? ledgerContext(question,brief,stocks,scenario) : '';
  const history=recentHistory(turns,share);
  function fill(q:string) {
    if (pending.current) return;
    setQuestion(q); setError('');input.current?.focus();
  }
  useImperativeHandle(ref,()=>({fill}),[]);
  useEffect(()=>{
    const controller=new AbortController();
    const check=()=>askAssistant({action:'status'},controller.signal,()=>{}).then(result=>{
      if (!controller.signal.aborted) {setAvailable(!!result.available);onStatus?.(!!result.available);}
    }).catch(()=>{if (!controller.signal.aborted) {setAvailable(false);onStatus?.(false);}});
    void check();
    window.addEventListener('focus',check);
    return ()=>{window.removeEventListener('focus',check);controller.abort();pending.current?.abort();};
  },[onStatus]);
  useEffect(()=>{
    const node=log.current;
    if (node && follow.current) node.scrollTop=node.scrollHeight;
  },[partial,stage,active,turns.length]);
  function change(id:string,next=threads) {
    if (pending.current) return;
    setThreads(next);setActive(id);setMenu(false);setPreview(false);setError('');setQuestion('');
    follow.current=true;
    setStorageError(!saveThreads(key,next,id));
    input.current?.focus();
  }
  function remove(id:string) {
    if (window.confirm('删除这段对话？只会移除本机的对话记录。'))
      change(active===id?'':active,threads.filter(t=>t.id!==id));
  }
  async function send() {
    const q=question.trim();
    if (!q || pending.current || available===undefined) return;
    if (/sk-[\w-]{12,}/i.test(q)) {setError('请删除问题中的密钥。');return;}
    const controller=new AbortController();
    const signal=controller.signal;
    pending.current=controller; follow.current=true;
    setError('');setPreview(false);setPartial('');
    setStage(stocks.length?'正在核对行情':'正在准备回答');
    let facts:StockFacts[]=[];
    function append(a:string,online:boolean,extra:Partial<Turn>={}) {
      const turn:Turn={q,a,online,shared:share,stocks,facts,note,web:online && web,time:Date.now(),...extra};
      const id=current?.id || crypto.randomUUID();
      const next=[{id,updated:Date.now(),turns:[...turns,turn]},...threads.filter(t=>t.id!==id)];
      setThreads(next);setActive(id);setStorageError(!saveThreads(key,next,id));
      setQuestion('');
    }
    try {
      if (stocks.length) facts=await loadStockFacts(stocks,brief,signal);
      if (signal.aborted) return;
      if (!available) {
        append(facts.length ? facts.map(f=>f.context).join('\n') :
          share?localAnswer(q,brief,scenario):'当前为本地分析，开启结合持仓后可计算组合指标。',false);
        return;
      }
      setStage(deep?'正在深入研究':'正在分析问题');
      const result=await askAssistant({action:'chat',stream:true,web,deep,question:q,summary:buildContext(note,facts),history},signal,event=>{
        if (signal.aborted) return;
        if ('delta' in event) setPartial(v=>v+event.delta);
        if ('stage' in event) setStage(event.stage);
      });
      if (signal.aborted) return;
      if (!result?.answer) throw Error('没有收到完整回答，请稍后再试。');
      append(result.answer+(result.truncated?'\n（达到输出上限，可继续追问）':''),true,
        {references:result.references,searched:result.searched});
    } catch(err) {
      if (!signal.aborted) setError(err instanceof Error?err.message:'回复中断，请重试。');
    } finally {
      if (pending.current===controller) {pending.current=null;setStage('');setPartial('');}
    }
  }
  const conversation=hasChat && <div ref={log} role="log" aria-label="对话记录" className="agent-log"
      onScroll={e=>{const n=e.currentTarget;follow.current=n.scrollHeight-n.scrollTop-n.clientHeight<100;}}>
    <div className="agent-col space-y-8">
      {turns.map((t,i)=><Message key={t.time||i} turn={t}/>)}
      {busy && <div className="space-y-4 text-[15px]">
        <p className="ml-auto w-fit max-w-[90%] rounded-2xl bg-blue-50 px-4 py-3 whitespace-pre-wrap break-words">{question}</p>
        <div role="status" className="flex items-center gap-2 text-sm text-blue-700"><span className="animate-pulse"><Icon name="spark"/></span>{partial?'正在回答':stage}…</div>
        {partial && <AnswerText text={partial}/>}
      </div>}
    </div>
  </div>;
  const composer=<div className="agent-col agent-bottom">
    {error && <p className="mb-2 text-sm text-amber-800" role="alert">{error}</p>}
    {storageError && <p className="mb-2 text-xs text-amber-800">浏览器空间不足，历史记录未能更新。</p>}
    {stocks.length>0 && <div className="mb-2 text-xs text-blue-700">研究对象　{stocks.map(s=>s.title).join('、')}</div>}
    {preview && <div className="mb-2 max-h-44 overflow-auto rounded-xl border border-zinc-200 bg-white p-4 text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
      <p>{share?'每次提问按需读取最新账本，可附带股票名称、代码、比例和指标。不会自动附带账户名、股数、成本金额或交易明细。':'不附带账本，仅携带关闭持仓后连续的对话节选。'}</p>
      {stocks.length>0 && <p>发送时查询上述股票的公开报价和历史涨跌。联网开关仅控制 DeepSeek 网页检索。</p>}
      <p>对话保存在当前浏览器，可在 AI 研究页删除。</p>
      {note && <p className="my-2 text-blue-800">{note}</p>}
      {history.map((t,i)=><details className="mt-1" key={i}><summary className="cursor-pointer">对话节选 · {t.q.slice(0,42)}</summary>{t.q}{'\n'}{t.a}</details>)}
    </div>}
    <form className="agent-input" onSubmit={e=>{e.preventDefault();void send();}}>
      <textarea ref={input} rows={full && !hasChat ? 3 : 2} aria-label="提问" placeholder={available?'问一个问题，或粘贴文章链接…':'询问持仓、配置或收益…'}
        value={question} maxLength={3000} readOnly={busy} onChange={e=>setQuestion(e.target.value)}
        onKeyDown={e=>{if (e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode!==229) {e.preventDefault();void send();}}}/>
      <div className="agent-tools">
        {available && <>
          <button type="button" disabled={busy} onClick={()=>{persist('-web',!web);setWeb(!web);}} aria-pressed={web} title="允许 DeepSeek 按需搜索和阅读网页"><Icon name="globe" size={15}/>联网</button>
          <button type="button" disabled={busy} onClick={()=>setDeep(!deep)} aria-pressed={deep}><Icon name="spark" size={15}/>深度思考</button>
        </>}
        <button type="button" disabled={busy} onClick={()=>{persist('-share',!share);setShare(!share);}} aria-pressed={share}><Icon name="layers" size={15}/>结合持仓</button>
        {busy?<button type="button" className="send" aria-label="停止回答" onClick={()=>pending.current?.abort()}><span className="size-3 rounded-xs bg-white"/></button>:
          <button type="submit" className="send" aria-label="发送" disabled={!question.trim()||available===undefined}><Icon name="arrowUp" size={19}/></button>}
      </div>
    </form>
    <div className="agent-footer">
      <span>{available?share?'DeepSeek · 按需附带持仓摘要和最近 8 轮对话节选':'DeepSeek · 不附带账本，保留普通对话上下文':'本地分析 · 未连接 DeepSeek'}</span>
      <button onClick={()=>setPreview(!preview)} aria-expanded={preview}>{preview?'收起':'数据范围'}</button>
      {!full && hasChat && <button disabled={busy} onClick={()=>change('')}>新对话</button>}
    </div>
  </div>;
  if (!full) return <div className="agent-mini mt-4">{conversation}{composer}</div>;
  return <div className={'agent-page'+(collapsed?' collapsed':'')+(menu?' menu-open':'')}>
    {menu && <button className="agent-shade" aria-label="关闭历史记录" onClick={()=>setMenu(false)}/>}
    <aside className="agent-rail">
      <div className="flex items-center justify-between">
        <h1 className="flex items-center gap-2 font-semibold text-blue-900"><Icon name="spark" size={20}/>AI 研究</h1>
        <button aria-label="收起侧栏" onClick={()=>{setMenu(false);setCollapsed(true);}}><Icon name="sidebar"/></button>
      </div>
      <button className="new-thread" disabled={busy} onClick={()=>change('')}><Icon name="plus" size={16}/>新对话</button>
      <Link href="/positions?import=1" className="-mt-4 mb-6 flex items-center justify-center gap-2 text-sm text-blue-700"><Icon name="snapshot" size={16}/>AI 导入持仓</Link>
      <h2 className="mb-2 text-xs text-zinc-500">对话历史</h2>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {threads.length===0 && <p className="mt-3 text-[13px] text-zinc-400">还没有对话</p>}
        {threads.map(t=><div key={t.id} className={'thread-item '+(t.id===active?'selected':'')}>
          <button disabled={busy} className="min-w-0 flex-1 truncate text-left" onClick={()=>change(t.id)} title={t.turns[0].q}>{t.turns[0].q}</button>
          <button disabled={busy} aria-label="删除对话" className="shrink-0 p-1 text-zinc-400 hover:text-red-500" onClick={()=>remove(t.id)}><Icon name="trash" size={14}/></button>
        </div>)}
      </div>
      <p className="mt-5 border-t border-zinc-200 pt-4 text-xs leading-5 text-zinc-500">对话仅保存在当前浏览器<br/>最近 24 个会话，每个最多 30 轮</p>
    </aside>
    <div className="agent-main">
      <div className="flex h-14 shrink-0 items-center gap-3 px-4 text-sm sm:px-7">
        <button className="rail-open" aria-label="打开历史记录" onClick={()=>{setCollapsed(false);setMenu(window.innerWidth<768);}}><Icon name="sidebar"/></button>
        <span className="min-w-0 flex-1 truncate font-medium text-zinc-600">{turns[0]?.q||'新对话'}</span>
        <span className="flex shrink-0 items-center gap-2 text-xs text-zinc-500"><i className={'size-2 rounded-full '+(available?'bg-blue-500':'bg-zinc-300')}/>{available?'DeepSeek':'本地分析'}</span>
        <button className="ml-1 rounded-lg border border-zinc-200 p-1.5" title="新对话" aria-label="开启新对话" disabled={busy} onClick={()=>change('')}><Icon name="plus" size={16}/></button>
      </div>
      {hasChat?<>{conversation}{composer}</>:<div className="agent-empty">
        <div className="agent-col">
          <div className="agent-mark"><Icon name="spark" size={31}/></div>
          <h2>今天想研究什么？</h2>
          <p className="mb-7 text-center text-sm text-zinc-500">{brief.usable?'结合当前持仓，查阅公告、财报和市场动态':'从一个问题开始，查阅公告、财报和市场动态'}</p>
        </div>
        {composer}
        <div className="agent-col">
          <div className="starter-grid">{prompts.map(p=><button key={p.title} onClick={()=>fill(p.q)}>
            <b><Icon name={p.icon} size={17}/>{p.title}</b><span>{p.q}</span>
          </button>)}</div>
          {share && !!holdings.length && <div className="flex flex-wrap items-center gap-2 py-6 text-xs text-zinc-500">我的持仓
            {holdings.slice(0,5).map(h=><button key={h.symbol} className="rounded-full border border-blue-100 bg-white px-3 py-1.5 text-blue-800 hover:bg-blue-50" onClick={()=>fill('请结合最新公告与我的仓位分析'+h.title)}>{h.title}</button>)}
          </div>}
        </div>
      </div>}
      <p className="agent-disclaimer">AI 回复可能有误，请核对来源与日期。仅供研究参考。</p>
    </div>
  </div>;
}
