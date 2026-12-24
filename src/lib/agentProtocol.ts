export type Reference = {url:string; title:string; date?:string; cited:boolean};
export type AgentReply = {answer:string; truncated:boolean; references?:Reference[]; searched?:boolean};
export type AgentEvent = {delta:string}|{stage:string}|{done:AgentReply}|{error:string};

// Only render clickable destinations supplied in search metadata, never model-generated HTML.
export function externalURL(raw:unknown) {
  if (typeof raw!=='string' || raw.length>2400) return;
  try {
    const url=new URL(raw);
    if (['https:','http:'].includes(url.protocol) && !url.username && !url.password &&
        !/^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[)/i.test(url.hostname))
      return url.href;
  } catch { /* Incomplete URL */ }
}

export async function readLines(body:ReadableStream<Uint8Array>, callback:(line:string)=>void) {
  const reader=body.getReader();
  const decoder=new TextDecoder();
  let tail='';
  try {
    while (true) {
      const {value,done}=await reader.read();
      tail+=decoder.decode(value,{stream:!done});
      const lines=tail.split('\n');
      tail=lines.pop()!;
      for (const line of lines) if (line.trim()) callback(line.trim());
      if (done) break;
    }
    if (tail.trim()) callback(tail.trim());
  } finally {reader.releaseLock();}
}
