import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import { POST } from '@/app/api/assistant/route';
import { budget,reserve } from '@/lib/server/assistantBudget';
import { portfolioBrief,stress } from '@/lib/portfolioBrief';
import { emptyRates } from '@/lib/fx';
import type { Position, Account } from '@/types';

const auth=vi.hoisted(()=>vi.fn());
const sql=vi.hoisted(()=>vi.fn());
vi.mock('@/lib/server/auth',()=>({getCurrentUser:auth}));
vi.mock('@/lib/server/db',()=>({query:sql}));
const memory=vi.hoisted(()=>new Map<string,string>());
vi.mock('node:fs',()=>{
  const fs = {
  existsSync:(path:string)=>memory.has(path),
  readFileSync:(path:string)=>memory.get(path),
  writeFileSync:(path:string,value:string)=>memory.set(path,value),
  renameSync:(from:string,to:string)=>memory.set(to,memory.get(from)!),
  mkdirSync:()=>{},
  };
  return {...fs,default:fs};
});
const host='127.0.0.1:3210';
const key='sk-axiaTestFixtureOnly';
function post(data:object,origin='http://'+host,temporary='',importing=false) {
  const body=JSON.stringify(data);
  return POST(new Request('http://'+host+'/api/assistant',{method:'POST',headers:{
    host,origin,'X-Axia-Import':importing?'positions':'','X-Axia-Key':temporary,'X-Axia-Assistant':'1','Content-Type':'application/json','Content-Length':String(Buffer.byteLength(body)),
  },body}));
}
const chat={action:'chat',question:'请分析',summary:'持仓 A 占比 35%',model:'deepseek-flash',history:[]};
const upstream=vi.fn();
beforeEach(()=>{
  memory.clear();
  upstream.mockReset();
  auth.mockReset();sql.mockReset();
  vi.stubEnv('AXIA_AI_MODEL','');
  vi.stubGlobal('fetch',upstream);
  vi.stubEnv('AXIA_LOCAL_ONLY','1');
  vi.stubEnv('DATABASE_URL','');
  vi.stubEnv('AXIA_AI_MONTHLY_CNY','10');
  vi.stubEnv('DEEPSEEK_API_KEY',key);
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
it('keeps status local and never includes secrets',async()=>{
  const response=await post({action:'status'});
  const text=await response.text();
  expect(text).not.toContain(key);
  expect(JSON.parse(text)).toEqual({available:true});
  expect(upstream).not.toHaveBeenCalled();
});
it('rejects foreign origins, unauthenticated cloud usage, and missing server credentials',async()=>{
  expect((await post(chat,'https://example.com')).status).toBe(403);

  expect((await post({...chat,question:key})).status).toBe(400);
  vi.stubEnv('DEEPSEEK_API_KEY','');
  expect((await post(chat)).status).toBe(503);
  vi.stubEnv('DATABASE_URL','configured');
  expect((await post(chat)).status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
});
it('never discloses billing or accepts browser credentials',async()=>{
  expect((await post({action:'balance'})).status).toBe(400);
  vi.stubEnv('DEEPSEEK_API_KEY','');
  expect((await post(chat,undefined,key)).status).toBe(503);
  expect(await (await post({action:'status'})).json()).toEqual({available:false});
  expect(upstream).not.toHaveBeenCalled();
});
it.each(['deepseek-flash','deepseek-v4-pro'])('only forwards approved fields to %s and charges once',async model=>{
  upstream.mockResolvedValueOnce(Response.json({usage:{prompt_tokens:3000,completion_tokens:1000},
    choices:[{message:{content:'分析结果',reasoning_content:'private'}}]}));
  vi.stubEnv('AXIA_AI_MODEL',model);
  const response=await post({...chat,model:'browser-override',accounts:[{name:'private'}],history:[{q:'first',a:'second'}]});
  const result=await response.json();
  expect(result.answer).toBe('分析结果');
  expect(JSON.stringify(result)).not.toContain('private');
  const [url,options]=upstream.mock.calls[0];
  expect(url).toBe('https://api.deepseek.com/chat/completions');
  expect(options.headers.Authorization).toBe('Bearer '+key);
  expect(options.body).not.toContain('private');
  const body=JSON.parse(options.body);
  expect(body.model).toBe(model);
  expect(result).toEqual({answer:'分析结果',truncated:false});
  expect(body.messages.map((m:{role:string})=>m.role)).toEqual(['system','user','assistant','user']);
  expect(body.thinking.type).toBe(model==='deepseek-flash'?'disabled':'enabled');
  expect(budget().used).toBe(model==='deepseek-flash'?.014:.054);
  expect([...memory.values()].join()).not.toMatch(/持仓|private|sk-|分析结果/);
});
it('reads the owner key without restart and never echoes it',async()=>{
  vi.stubEnv('DEEPSEEK_API_KEY','');
  const file=process.cwd()+'/.axia-private/deepseek.key';
  memory.set(file,key);
  upstream.mockResolvedValueOnce(Response.json({usage:{prompt_tokens:40,completion_tokens:30},choices:[{message:{content:'ok'}}]}));
  const response=await post(chat,undefined,'sk-neverTrustTheClient');
  expect(response.status).toBe(200);
  expect(await response.text()).not.toContain(key);
  expect(upstream.mock.calls[0][1].headers.Authorization).toBe('Bearer '+key);
  memory.delete(file);
  expect((await post(chat)).status).toBe(503);
});
it('uses a shared atomic budget for signed-in site users and stops at its ceiling',async()=>{
  vi.stubEnv('DATABASE_URL','configured');
  auth.mockResolvedValue({id:'test-user'});
  sql.mockResolvedValueOnce({rowCount:1}).mockResolvedValueOnce({rowCount:1}).mockResolvedValueOnce({rowCount:0});
  upstream.mockResolvedValueOnce(Response.json({usage:{prompt_tokens:25,completion_tokens:15},choices:[{message:{content:'ok'}}]}));
  expect((await post(chat)).status).toBe(200);
  expect((await post(chat)).status).toBe(429);
  expect(sql.mock.calls[0][0]).toContain('ON CONFLICT');
  expect(sql.mock.calls[0][1][2]).toBe(10000000);
  expect(JSON.stringify(sql.mock.calls)).not.toMatch(/sk-|请分析|持仓/);
  expect(upstream).toHaveBeenCalledTimes(1);
});
it('prevents double spending on overlapping requests',async()=>{
  vi.stubEnv('AXIA_AI_MONTHLY_CNY','0.02');
  const settle=reserve('deepseek-flash',1000)!;
  expect((await post(chat)).status).toBe(429);
  expect(upstream).not.toHaveBeenCalled();
  settle(1200);
  expect(budget().used).toBe(.0012);
});
it('does not retry errors and releases a rejected request reservation',async()=>{
  upstream.mockResolvedValueOnce(new Response('bad '+key,{status:402}));
  const res=await post(chat);
  expect(res.status).toBe(503);
  expect(await res.text()).not.toContain(key);
  expect(budget().used).toBe(0);
  upstream.mockRejectedValueOnce(Error('timeout'));
  expect((await post(chat)).status).toBe(503);
  expect(budget().used).toBeGreaterThan(0);
  expect(upstream).toHaveBeenCalledTimes(2);
});

const pnl={change:0,changePercent:0};
const account={id:'private',currency:'CNY',name:'不发送账户',balance:1000} as Account;
const holding={name:'不发送名字',symbol:'00700',assetType:'stock',accountId:account.id,quantity:5,avgCost:90,currentPrice:100} as Position;
const state={
  accounts:[account,{...account,id:'second',currency:'HKD',balance:250}],
  positions:[holding,{...holding,accountId:'second'}],rates:{...emptyRates(),HKD:.8},
  allocation:[],pnl:{daily:pnl,monthly:pnl,yearly:pnl},missing:3,complete:true,
};
it('merges positions across accounts, counts foreign cash, and separates alias text from local figures',()=>{
  const b=portfolioBrief(state);
  expect(b.total).toBe(2000);
  expect(b.holdings).toHaveLength(1);
  expect(b.top.gain).toBe(80);
  expect(b.summary).toContain('持仓 A · 股票 40.00%');
  expect(b.summary).toContain('HKD 50.00%');
  expect(b.summary).not.toMatch(/不发送|private|00700|second|2000/);
  expect(stress(b,0,20)).toMatchObject({change:-160,impact:-8});
  expect(stress(b,1,5)).toMatchObject({change:-50,impact:-2.5});
});
it('does not invent a risk result with missing FX or no assets',()=>{
  for (const input of [{...state,rates:emptyRates()},{...state,positions:[],accounts:[]}]) {
    const b=portfolioBrief(input);
    expect(b.usable).toBe(false);
    expect(b.summary).not.toMatch(/NaN|Infinity|持仓 A/);
    expect(stress(b,0,10)).toBeUndefined();
  }
});

it('attaches both web tools to research and never reports a search without evidence',async()=>{
  upstream.mockResolvedValueOnce(Response.json({choices:[{message:{content:'直接回答'}}]}));
  const res=await post({...chat,web:true,deep:true});
  expect(await res.json()).toMatchObject({searched:false,references:[]});
  expect(JSON.parse(upstream.mock.calls[0][1].body)).toMatchObject({
    model:'deepseek-flash',thinking:{type:'enabled'},
    tools:[{type:'deepseek_web_search'},{type:'deepseek_read_url'}],
  });
});

it('rejects remote images and uses the owner budget for isolated position recognition',async()=>{
  const payload={action:'positions',text:'虚拟持仓 00700',image:'',history:[{q:'hidden'}],accountId:'never-send'};
  expect((await post({...payload,image:'https://example.com/holding.jpg'},undefined,'',true)).status).toBe(400);
  expect((await post({...payload,text:key},undefined,'',true)).status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
  const content=JSON.stringify({rows:[{assetType:'stock',symbol:'00700',quantity:200,id:'unknown',quote:{source:'fake'}}]});
  upstream.mockResolvedValueOnce(Response.json({usage:{prompt_tokens:2000,completion_tokens:1000},choices:[{message:{content},finish_reason:'stop'}]}));
  const res=await post(payload,undefined,'',true);
  const result=await res.json();
  expect(result.rows[0]).toMatchObject({symbol:'00700',currency:'HKD',quantity:'200',currentPrice:'',avgCost:''});
  expect(JSON.stringify(result)).not.toMatch(/unknown|fake|sk-/);
  const body=upstream.mock.calls[0][1].body;
  expect(body).not.toMatch(/never-send|hidden|deepseek_web_search|deepseek_read_url/);
  expect(budget().used).toBe(.012);
  expect([...memory.values()].join()).not.toContain('00700');
});

it('does not flag confirmed fund NAVs or manually valued bank products as missing quotes',()=>{
  const fund={...holding,assetType:'fund' as const,symbol:'000001',quote:{tier:'confirmed',source:'净值',timestamp:'2026-01-12'}};
  const bank={...holding,assetType:'bank_cash' as const,symbol:'',currency:'CNY'};
  const result=portfolioBrief({...state,positions:[fund,bank]});
  expect(result.summary).not.toContain('未使用实时行情');
  expect(portfolioBrief({...state,positions:[fund,bank,holding]}).summary).toContain('1 笔证券持仓未使用实时行情');
});
