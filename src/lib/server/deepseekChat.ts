import { externalURL, readLines, type AgentEvent, type AgentReply, type Reference } from '../agentProtocol';
import { charge, type Model } from './assistantBudget';

type Page={url?:string;title?:string;published_at?:string};
type WebCall={status:string;kind:string;sources?:Page[];page?:Page};
type Message={
  content?:string;
  annotations?:{type:string;url_citation?:Page & {end_index:number}}[];
  server_tool_calls?:{calls:WebCall[]}[];
};
type Chunk={
  usage?:{prompt_tokens:number;completion_tokens:number;server_tool_use?:{tool_search?:number;tool_fetch?:number}};
  error?:unknown;
  choices?:{finish_reason?:string;delta?:Message;message?:Message;server_tool_event?:{type:string;call?:WebCall}}[];
};

export function finalReply(message:Message, reason:string, web:boolean, invoked=false):AgentReply {
  const content=message.content;
  if (typeof content!=='string' || !content.trim() || reason==='content_filter') throw Error('No answer');
  const truncated=reason==='length';
  if (!web) return {answer:content.trim(),truncated};
  const sources=new Map<string,Page>();
  for (const step of message.server_tool_calls ?? []) {
    for (const call of step.calls ?? []) {
      if (call.status!=='completed') continue;
      invoked=true;
      for (const page of [...(call.sources ?? []),call.page]) {
        const url=externalURL(page?.url);
        if (page && url) sources.set(url,page);
      }
    }
  }
  const references:Reference[]=[];
  function add(page:Page, cited:boolean) {
    const url=externalURL(page.url);
    if (!url) return;
    const id=references.findIndex(r=>r.url===url);
    if (id!==-1) return id+1;
    if (references.length>=24) return;
    const source=sources.get(url);
    const date=source?.published_at?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    return references.push({url,cited,date,title:(source?.title || page.title || new URL(url).hostname).slice(0,180)});
  }
  // Provider annotation offsets count Unicode code points, not UTF-16 units.
  const chars=Array.from(content);
  const markers=new Map<number,Set<number>>();
  for (const note of message.annotations ?? []) {
    const info=note.url_citation;
    if (note.type!=='url_citation' || !info) continue;
    const id=add(info,true);
    if (!id || !Number.isInteger(info.end_index) || info.end_index<1 || info.end_index>chars.length) continue;
    const ids=markers.get(info.end_index) ?? new Set<number>();
    ids.add(id);
    markers.set(info.end_index,ids);
  }
  for (const [offset,ids] of markers) chars[offset-1]+=[...ids].map(id=>'〔'+id+'〕').join('');
  if (!references.length) for (const page of [...sources.values()].slice(0,6)) add(page,false);
  return {answer:chars.join('').trim(),truncated,references,searched:invoked || references.length>0};
}

export async function providerResponse(res:Response, model:Model, web:boolean,
  settle:(cost:number)=>void|Promise<void>, emit?:(event:AgentEvent)=>void) {
  const message:Message={};
  let usage:Chunk['usage'], finish='', failed=false, invoked=false;
  function accept(chunk:Chunk) {
    if (chunk.usage) usage=chunk.usage;
    if (chunk.error) failed=true;
    const choice=chunk.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finish=choice.finish_reason;
    const step=choice.server_tool_event;
    if (step?.type==='call_started') emit?.({stage:step.call?.kind==='read_link'?'正在阅读网页':'正在检索公开资料'});
    if (step?.type==='call_completed' && step.call?.status==='completed') {
      invoked=true;
      emit?.({stage:'正在核对资料'});
    }
    const delta=choice.delta || choice.message;
    if (!delta) return;
    if (typeof delta.content==='string' && delta.content) {
      message.content=(message.content ?? '')+delta.content;
      emit?.({delta:delta.content});
    }
    if (delta.annotations) message.annotations=delta.annotations;
    if (delta.server_tool_calls) message.server_tool_calls=delta.server_tool_calls;
  }
  if (res.headers.get('content-type')?.includes('text/event-stream') && res.body) {
    await readLines(res.body,line=>{
      if (!line.startsWith('data:')) return;
      const raw=line.slice(5).trim();
      if (raw && raw!=='[DONE]') accept(JSON.parse(raw));
    });
    if (!finish) failed=true;
  } else accept(await res.json());
  if (usage && Number.isSafeInteger(usage.prompt_tokens) && Number.isSafeInteger(usage.completion_tokens)
      && usage.prompt_tokens>=0 && usage.completion_tokens>=0) {
    await settle(charge(model,usage.prompt_tokens,usage.completion_tokens));
  }
  if (failed) throw Error('Incomplete response');
  return finalReply(message,finish,web,invoked || !!usage?.server_tool_use?.tool_search || !!usage?.server_tool_use?.tool_fetch);
}

export function streamReply(res:Response,model:Model,web:boolean,settle:(cost:number)=>void|Promise<void>,abort:AbortController) {
  const encoder=new TextEncoder();
  const body=new ReadableStream({
    async start(controller) {
      const emit=(event:AgentEvent)=>{
        if (!abort.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(event)+'\n'));
      };
      try {
        const result=await providerResponse(res,model,web,settle,emit);
        emit({done:result});
      } catch {
        emit({error:'回复未完成，请缩短问题或稍后重试。'});
      } finally { if (!abort.signal.aborted) controller.close(); }
    },
    cancel() { abort.abort(); },
  });
  return new Response(body,{headers:{'Content-Type':'application/x-ndjson; charset=utf-8',
    'Cache-Control':'private, no-store, no-transform','X-Accel-Buffering':'no'}});
}
