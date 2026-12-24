import symbols from '@/data/symbols.json';
import type { Brief } from './portfolioBrief';
import { focusStocks, stockCode, type StockFocus, type StockFacts } from './stockChat';
import type { Reference } from './agentProtocol';

export type Turn = {
  q:string; a:string; online:boolean; shared:boolean; stocks:StockFocus[]; facts:StockFacts[];
  references?:Reference[]; searched?:boolean; web?:boolean; note?:string; time?:number;
};
export type Thread = {id:string; updated:number; turns:Turn[]};
const catalog=new Map(symbols.stocks.map(s=>[s.symbol,s.name]));
export function portfolioStocks(brief:Brief) {
  const seen=new Set<string>();
  const list:StockFocus[]=[];
  for (const h of brief.holdings) {
    const symbol=stockCode(h.symbol);
    if (seen.has(symbol) || h.type!=='stock' || !/^(?:\d{5,6}|[A-Z]{1,5})$/.test(symbol)) continue;
    seen.add(symbol);
    list.push({symbol,title:catalog.has(symbol)?catalog.get(symbol)+'（'+symbol+'）':symbol});
  }
  return list;
}

const portfolio=/组合|账户|持仓|仓位|重仓|投资|配置|再平衡|资产|敞口|分散|风险|盈亏|收益|回撤|现金|减仓|加仓|我买|我的股票|我的基金|我的钱|汇率|港币|美元|压力测试|复盘|我受|对我|我的影响|假设下跌/;
const continuation=/它|这家|该公司|这只|该股|接下来|接着|上述|上面|刚才|前面|再谈|继续|追问|具体|再说|展开|后续|^那|呢[？?]?$|为啥|为什么|财报|业绩|毛利|净利|现金流|分红|盈利|补贴|竞争|外卖|估值|目标价|市盈率|股价|涨跌|管理层|驱动|判断因素|催化|情景|假如|假设|如果|怎么看|多大影响|风险点/;
const general=/整体|全仓|全部|所有持仓|持仓集中|配置比例|资产配置|分散投资|切换话题|换个话题|换个问题/;

export function researchFocus(q:string,brief:Brief,last?:Turn) {
  const direct=focusStocks(q,brief);
  if (direct.length) return direct;
  const holdings=portfolioStocks(brief);
  if (/最大仓位|最大持仓|第一大|头号重仓|重仓第一|最重的/.test(q)) return holdings.slice(0,1);
  if (/第二大|第二只/.test(q)) return holdings.slice(1,2);
  if (/所有持仓|前[三3]大|主要持仓|重仓股|持仓股|我持有的股票/.test(q)) return holdings.slice(0,3);
  if (last?.shared && last.stocks.length && !general.test(q) && continuation.test(q)) return last.stocks;
  return [];
}

function exposure(brief:Brief,stock:StockFocus,q:string) {
  if (!brief.usable) return '';
  const positions=brief.holdings.filter(h=>h.type==='stock' && stockCode(h.symbol)===stock.symbol);
  const value=positions.reduce((sum,h)=>sum+h.value,0);
  const gain=positions.reduce((sum,h)=>sum+h.gain,0);
  if (!(value>0)) return '';
  const weight=value/brief.total;
  const match=q.match(/(下跌|下降|跌|回撤|上涨|涨|上升)\s*(\d+(?:\.\d+)?)\s*[%％]/);
  const shock=match && Number(match[2])<=100 ? Number(match[2])*(/涨|升/.test(match[1])?1:-1) : -10;
  const cost=value-gain;
  const basis=cost>0 ? '按持仓成本计算的浮盈亏率 '+(100*gain/cost).toFixed(2)+'%。' : '';
  return stock.title+' 占投资资产 '+(100*value/brief.invested).toFixed(2)+'%，占总资产 '+(100*weight).toFixed(2)+'%。'+basis+
    '假设该股变动 '+shock+'%，其他价格及汇率不变，总资产变动约 '+(shock*weight).toFixed(2)+'%。';
}

export function ledgerContext(q:string,brief:Brief,stocks:StockFocus[],scenario?:string) {
  const rows=stocks.map(s=>exposure(brief,s,q)).filter(Boolean);
  if (!brief.usable && !brief.holdings.length) return '';
  const overview=portfolio.test(q) || !!rows.length || (stocks.length && brief.usable);
  if (!overview) return '';
  const lines=['本轮账本估值（以账本持仓价为准，可能不同于本次市场报价）'];
  if (!stocks.length || general.test(q)) {
    lines.push(brief.summary);
    if (brief.usable) {
      const labels=brief.holdings.slice(0,5).flatMap((h,i)=>{
        if (h.type!=='stock') return [];
        const symbol=stockCode(h.symbol);
        const name=catalog.get(symbol);
        return name ? '持仓 '+String.fromCharCode(65+i)+' 为 '+name+'（'+symbol+'）' : [];
      });
      if (labels.length) lines.push(labels.join('，'));
    }
  } else {
    lines.push(...brief.summary.split('\n').filter(line=>/^(股票 |基金 |现金 |银行理财 |外币敞口|组合简易|暂缺)/.test(line)));
  }
  if (rows.length) lines.push(...rows);
  if (brief.usable) for (const stock of stocks) {
    if (!brief.holdings.some(h=>h.type==='stock' && stockCode(h.symbol)===stock.symbol))
      lines.push('本轮账本没有匹配 '+stock.title+' 的直接股票持仓，请勿套用旧仓位。');
  }
  if (scenario && /压力测试|情景|模拟/.test(q)) lines.push('页面压力测试：'+scenario);
  return lines.join('\n');
}

// Retain recent discussion and a compact source trail, but never reasoning or tool payloads.
export function recentHistory(turns:Turn[],share:boolean) {
  let remaining=12200;
  const list:{q:string;a:string}[]=[];
  for (const turn of turns.slice(-8).reverse()) {
    if (turn.shared!==share) break;
    if (!turn.online) continue;
    remaining-=turn.q.length;
    if (remaining<160) break;
    const trail=(turn.references ?? []).filter(r=>r.cited).slice(0,3)
      .map(r=>r.title+' '+r.url.slice(0,250)).join('\n');
    const answer=turn.a.replace(/〔\d+〕/g,'').slice(0,2400);
    const a=(answer+(trail?'\n上轮参考来源（需核实最新状态）\n'+trail:'')).slice(0,Math.min(3300,remaining));
    list.unshift({q:turn.q,a});
    remaining-=a.length;
  }
  return list;
}

export function buildContext(ledger:string,facts:StockFacts[]) {
  return [ledger,...facts.map(f=>[f.title,...f.lines].join('\n'))].filter(Boolean).join('\n\n')
    || '本轮没有附加账本数据，请正常回答用户问题。';
}
