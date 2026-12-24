import {expect,it,vi} from 'vitest';
import {finalReply,providerResponse} from '@/lib/server/deepseekChat';
import {externalURL} from '@/lib/agentProtocol';
import {researchFocus,ledgerContext,recentHistory,buildContext,type Turn} from '@/lib/researchContext';
import type {Brief} from '@/lib/portfolioBrief';

const top={symbol:'03690',type:'stock',name:'本地私有名称',value:5363,gain:-100};
const brief={usable:true,total:10000,invested:9900,summary:'股票 99%',holdings:[top]} as Brief;
const stocks=researchFocus('美团股价分析',brief);
const first:Turn={q:'美团股价分析',a:'原始回答',stocks,shared:true,online:true,facts:[]};

it('re-evaluates an implicit follow-up with current exposure, including exits',()=>{
  expect(stocks[0].symbol).toBe('03690');
  const next=researchFocus('外卖竞争会如何影响它？',brief,first);
  expect(next).toEqual(stocks);
  const q='如果跌20%呢？';
  const focus=researchFocus(q,brief,{...first,stocks:next});
  const note=ledgerContext(q,brief,focus);
  expect(note).toContain('53.63%');
  expect(note).toContain('-10.73%');
  expect(note).not.toMatch(/本地私有名称|5363|10000/);
  expect(ledgerContext(q,{...brief,total:20000},focus)).toContain('-5.36%');
  expect(ledgerContext(q,{...brief,holdings:[]},focus)).toContain('没有匹配');
  expect(researchFocus('腾讯呢？',brief,first)[0].symbol).toBe('00700');
  expect(researchFocus('介绍一下长城的历史',brief,first)).toEqual([]);
  expect(ledgerContext('写一封感谢信',brief,[],'无关测试')).toBe('');
  expect(buildContext('',[])).toContain('没有附加账本');
});
it('never carries private context across the sharing boundary',()=>{
  const plain={...first,q:'普通问题',shared:false,a:'普通回答',stocks:[]};
  expect(recentHistory([first],false)).toEqual([]);
  expect(recentHistory([first,plain],false)).toEqual([{q:plain.q,a:plain.a}]);
  expect(recentHistory([first,plain],true)).toEqual([]);
  expect(recentHistory(Array(10).fill(first),true)).toHaveLength(8);
});
const url='https://example.com/report';
const annotation={type:'url_citation',url_citation:{url,end_index:3}};
it('places deduplicated citations at code point offsets and discards unsafe references',()=>{
  const result=finalReply({content:'🚀增长！',annotations:[annotation,annotation,
    {type:'url_citation',url_citation:{url:'javascript:alert(1)',end_index:1}}],
    server_tool_calls:[{calls:[{kind:'search',status:'completed',sources:[{url,title:'季报',published_at:'2026-01-01T00:00:00Z'}]}]}]},
    'stop',true);
  expect(result.answer).toBe('🚀增长〔1〕！');
  expect(result.references).toEqual([{url,title:'季报',cited:true,date:'2026-01-01'}]);
  expect(externalURL('http://127.0.0.1:3210/')).toBeUndefined();
  expect(finalReply({content:'普通答案'},'stop',true).searched).toBe(false);
});
it('streams only public content, processes final citations and settles usage once',async()=>{
  const chunks=[
    {choices:[{server_tool_event:{type:'call_started',call:{kind:'search'}}}]},
    {choices:[{delta:{reasoning_content:'hidden',content:'🚀增'}}]},
    {choices:[{delta:{content:'长',annotations:[annotation]},finish_reason:'stop'}]},
    {usage:{prompt_tokens:400,completion_tokens:50},choices:[]},
  ];
  const res=new Response(chunks.map(c=>'data: '+JSON.stringify(c)+'\n\n').join('')+'data: [DONE]\n\n',
    {headers:{'content-type':'text/event-stream'}});
  const emit=vi.fn(),settle=vi.fn();
  const result=await providerResponse(res,'deepseek-flash',true,settle,emit);
  expect(result.answer).toBe('🚀增长〔1〕');
  expect(result.searched).toBe(true);
  expect(JSON.stringify(emit.mock.calls)).not.toContain('hidden');
  expect(settle).toHaveBeenCalledExactlyOnceWith(1200);
});
