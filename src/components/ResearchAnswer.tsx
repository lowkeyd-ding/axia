import { Fragment, useState } from 'react';
import { externalURL, type Reference } from '@/lib/agentProtocol';
import type { Turn } from '@/lib/researchContext';
import Icon from './Icon';

function inline(text:string,refs:Reference[]) {
  return text.split(/(\*\*[^*]+\*\*|〔\d+〕|`[^`]+`)/g).map((chunk,i)=>{
    if (chunk.startsWith('**') && chunk.endsWith('**') && chunk.length>4)
      return <strong key={i} className="font-semibold text-blue-900">{inline(chunk.slice(2,-2),refs)}</strong>;
    const id=chunk.match(/^〔(\d+)〕$/)?.[1];
    if (id) {
      const ref=refs[Number(id)-1];
      const href=externalURL(ref?.url);
      if (href) return <a key={i} className="mx-0.5 inline-flex min-w-4 justify-center rounded bg-blue-100 px-1 align-super text-[10px] leading-4 text-blue-800" href={href} title={ref.title} target="_blank" rel="noopener noreferrer">{id}</a>;
    }
    if (chunk.charCodeAt(0)===96 && chunk.charCodeAt(chunk.length-1)===96) return <code className="rounded bg-zinc-100 px-1" key={i}>{chunk.slice(1,-1)}</code>;
    return chunk;
  });
}

export function AnswerText({text,refs=[]}:{text:string;refs?:Reference[]}) {
  const rows=text.split('\n');
  const blocks=[];
  const cells=(s:string)=>s.trim().replace(/^\||\|$/g,'').split('|').map(c=>c.trim());
  for (let i=0;i<rows.length;i++) {
    const line=rows[i].trim();
    if (!line) continue;
    if (line.includes('|') && rows[i+1]?.includes('|') && cells(rows[i+1]).every(c=>/^:?-{2,}:?$/.test(c))) {
      const columns=cells(line);
      const data:string[][]=[];
      const start=i++;
      while (rows[i+1]?.includes('|')) data.push(cells(rows[++i]));
      blocks.push(<div className="max-w-full overflow-x-auto rounded-xl border border-zinc-200" key={start}>
        <table className="w-full text-left text-[13px] leading-6">
          <thead className="bg-blue-50 text-blue-900"><tr>{columns.map((h,j)=><th key={j} className="px-3 py-2 whitespace-nowrap">{inline(h,refs)}</th>)}</tr></thead>
          <tbody>{data.map((r,k)=><tr key={k} className="border-t border-zinc-100">{r.map((v,j)=><td key={j} className="min-w-24 px-3 py-2 align-top">{inline(v,refs)}</td>)}</tr>)}</tbody>
        </table>
      </div>);
    } else if (/^#{1,5}\s/.test(line)) {
      blocks.push(<h3 key={i} className="pt-2 text-base font-semibold text-blue-900">{inline(line.replace(/^#+\s+/,''),refs)}</h3>);
    } else if (/^[-*]\s/.test(line)) {
      blocks.push(<div key={i} className="flex gap-2"><span className="text-blue-500">•</span><p className="min-w-0">{inline(line.slice(2),refs)}</p></div>);
    } else if (/^---+$/.test(line)) blocks.push(<hr key={i} className="border-zinc-100"/>);
    else blocks.push(<p key={i}>{inline(line,refs)}</p>);
  }
  return <div className="min-w-0 space-y-2.5 leading-[1.85] [overflow-wrap:anywhere]">{blocks}</div>;
}

export function Message({turn}:{turn:Turn}) {
  const [copied,setCopied]=useState(false);
  const refs=turn.references ?? [];
  return <article className="min-w-0 space-y-4 text-[15px] [overflow-wrap:anywhere]">
    <p className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-md bg-blue-50 px-4 py-3 leading-6 whitespace-pre-wrap text-blue-900">{turn.q}</p>
    <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
      <span className="flex items-center gap-1.5 text-sm font-semibold text-blue-700"><Icon name="spark"/>{turn.online?'AXIA AI':'本地分析'}</span>
      {turn.web && <span>{turn.searched ? '已联网检索' : '本轮未检索网页'}</span>}
      {turn.note && <span>· 已结合持仓</span>}
      <button className="ml-auto inline-flex items-center gap-1 hover:text-blue-700" onClick={async()=>{
        try {
          await navigator.clipboard.writeText([turn.a,...refs.map((r,i)=>(i+1)+'. '+r.title+' '+r.url)].join('\n'));
          setCopied(true);setTimeout(()=>setCopied(false),1800);
        } catch {setCopied(false);}
      }}><Icon name="copy" size={14}/>{copied?'已复制':'复制'}</button>
    </div>
    <AnswerText text={turn.a} refs={refs}/>
    {refs.length>0 && <details className="rounded-xl border border-zinc-200 bg-white px-4 py-3 text-[13px] leading-5">
      <summary className="cursor-pointer font-medium text-blue-800">{refs.some(r=>r.cited)?'引用来源':'检索结果'} · {refs.length}　<span className="font-normal text-zinc-500">{[...new Set(refs.map(r=>new URL(externalURL(r.url)||'https://invalid').hostname.replace(/^www\./,'')))].slice(0,2).join('、')}</span></summary>
      <ol className="mt-2 divide-y divide-zinc-100">
        {refs.map((r,i)=>{
          const url=externalURL(r.url);
          return url && <li key={url}><a href={url} target="_blank" rel="noopener noreferrer" className="flex items-start gap-2 py-2 hover:text-blue-600">
            <span className="text-blue-700">{i+1}.</span><span className="min-w-0 flex-1">{r.title}<span className="block text-xs text-zinc-500">{new URL(url).hostname} {r.date}</span></span><Icon name="external" size={14}/>
          </a></li>;
        })}
      </ol>
    </details>}
    {(!!turn.facts.length || turn.note) && <details className="rounded-xl bg-blue-50/70 px-4 py-3 text-[13px] leading-6 text-blue-900">
      <summary className="cursor-pointer">核对{turn.facts.length?'行情与区间涨跌':'本轮持仓数据'}　{turn.facts.map(f=>f.title).join('、')}</summary>
      {turn.facts.map(f=><Fragment key={f.title}><b>{f.title}</b>{f.lines.map(l=><p key={l}>{l}</p>)}</Fragment>)}
      {turn.note && <p className="mt-2 whitespace-pre-wrap">{turn.note}</p>}
    </details>}
  </article>;
}
