import {readLines,type AgentReply,type AgentEvent} from './agentProtocol';
import type { Thread } from './researchContext';

export async function askAssistant(data:object,signal:AbortSignal,emit:(e:AgentEvent)=>void) {
  const res=await fetch('/api/assistant',{
    method:'POST',cache:'no-store',signal,
    headers:{'Content-Type':'application/json','X-Axia-Assistant':'1'},
    body:JSON.stringify(data),
  });
  if (!res.ok) {
    const detail=await res.json().catch(()=>null);
    throw Error(detail?.error || '服务暂时不可用。');
  }
  if (!res.headers.get('content-type')?.includes('ndjson') || !res.body) return res.json();
  let result:AgentReply|undefined;
  await readLines(res.body,line=>{
    const event:AgentEvent=JSON.parse(line);
    if ('error' in event) throw Error(event.error);
    if ('done' in event) result=event.done;
    else emit(event);
  });
  if (!result) throw Error('回复中断，请稍后重试。');
  return result;
}

export function readThreads(key:string):Thread[] {
  try {
    const data=JSON.parse(localStorage.getItem(key)||'[]');
    if (Array.isArray(data)) return data.filter(t=>typeof t?.id==='string' && Array.isArray(t.turns) && t.turns.length &&
      t.turns.every((v:Thread['turns'][number])=>typeof v?.q==='string' && typeof v.a==='string' && Array.isArray(v.stocks) && Array.isArray(v.facts)));
  } catch { /* No storage in private mode. */ }
  return [];
}

export function saveThreads(key:string,list:Thread[],id:string) {
  try {
    const recent=list.slice(0,24).map(t=>({...t,turns:t.turns.slice(-30)}));
    while (recent.length>1 && JSON.stringify(recent).length>550000) recent.pop();
    localStorage.setItem(key,JSON.stringify(recent));
    sessionStorage.setItem(key+'-active',id);
    return true;
  } catch { return false; }
}
