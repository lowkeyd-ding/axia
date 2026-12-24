import type { Account, Position, AssetType, TargetAllocation } from '@/types';
import { ASSET_TYPE_CONFIG, isBankProduct } from '@/types';
import { convertToAccountCNY, getPositionCurrency, type FxRates } from './fx';
import { getBusinessDate } from './businessDate';
import type { PeriodPnL, PnLStats } from './hooks/usePnLStats';

type Holding = { symbol:string; name:string; type:AssetType; value:number; gain:number };
type Input = {
  accounts: Account[];
  positions: Position[];
  rates: FxRates;
  allocation: {type:AssetType;percentage:number}[];
  target?: TargetAllocation;
  pnl: PnLStats;
  missing: number;
  complete: boolean;
};
const percent = (n:number) => Number.isFinite(n) ? n.toFixed(2)+'%' : '暂无';
const periodReturn = (item:PeriodPnL) => percent(item.changePercent)
  + (item.excluded?.length ? '（跳过 '+item.excluded.length+' 项，仅统计可估值部分）' : '');
const currencies = ['HKD','USD','EUR','JPY','GBP'];

// The general summary never contains symbols or names. Named stock questions have a separate, minimal context.
export function portfolioBrief({accounts,positions,rates,allocation,target,pnl,missing,complete}:Input) {
  const cashCurrency = new Map(accounts.map(a=>[a.id,a.currency || 'CNY']));
  const grouped = new Map<string,Holding>();
  const exposure = new Map<string,number>();
  let total = 0, invested = 0, uncertain = 0;
  const include = (amount:number, currency:string) => {
    const value = convertToAccountCNY(amount,currency,'CNY',rates);
    total += value;
    if (currencies.includes(currency)) exposure.set(currency,(exposure.get(currency) ?? 0)+value);
    return value;
  };
  for (const account of accounts) include(account.balance,account.currency || 'CNY');
  for (const p of positions) {
    const currency = getPositionCurrency(p.symbol,p.assetType,p.currency,cashCurrency.get(p.accountId) || 'CNY');
    const value = include(p.quantity*p.currentPrice,currency);
    invested += value;
    const gain = convertToAccountCNY(p.quantity*(p.currentPrice-p.avgCost),currency,'CNY',rates);
    const key = p.assetType+'|'+currency+'|'+(p.symbol.trim().toUpperCase() || p.id);
    const current = grouped.get(key) ?? {symbol:p.symbol,name:p.name,type:p.assetType,value:0,gain:0};
    current.value += value;
    current.gain += gain;
    grouped.set(key,current);
    if (!isBankProduct(p.assetType) && (!p.quote || !['realtime','confirmed'].includes(p.quote.tier) || !(p.currentPrice>0))) uncertain++;
  }
  const usable = Number.isFinite(total) && total>0 && positions.every(p=>p.currentPrice>0 && cashCurrency.has(p.accountId));
  const holdings = [...grouped.values()].sort((a,b)=>b.value-a.value);
  const top = holdings[0];
  const fx = [...exposure.entries()].filter(([,value])=>value!==0).sort((a,b)=>Math.abs(b[1])-Math.abs(a[1]));
  const scenarios = [
    ...holdings.slice(0,5).map((h,i)=>({label:h.name,alias:'持仓 '+String.fromCharCode(65+i),value:h.value})),
    ...fx.map(([code,value])=>({label:code+' 兑人民币',alias:code+' 兑人民币',value})),
  ];
  const health = [
    missing>0 ? '有 '+missing+' 个月末未保存资产快照，不能据此推断交易缺失' : '',
    !complete ? '绩效数据不完整' : '',
    uncertain ? uncertain+' 笔证券持仓未使用实时行情或确认净值' : '',
  ].filter(Boolean);
  const summary = ['按人民币估值，日期 '+getBusinessDate()];
  if (usable) {
    summary.push('总资产占比及已设置的目标');
    for (const row of allocation) {
      const goal=target?.allocations.find(t=>t.category===row.type)?.percentage;
      summary.push(ASSET_TYPE_CONFIG[row.type].label+' '+percent(row.percentage)+(goal==null?'':'，目标 '+percent(goal)));
    }
    if (holdings.length) summary.push('前五大持仓占总资产比例及浮盈亏占总资产比例（按当前汇率，不含已清仓交易）');
    holdings.slice(0,5).forEach((h,i)=>summary.push(scenarios[i].alias+' · '+ASSET_TYPE_CONFIG[h.type].label+
      ' '+percent(100*h.value/total)+'，浮盈亏占比 '+percent(100*h.gain/total)));
    summary.push('外币敞口（含现金）占总资产 '+(fx.map(([code,value])=>code+' '+percent(100*value/total)).join('，') || '无'));
    summary.push('组合简易收益率：今日 '+periodReturn(pnl.daily)+'，本月 '+periodReturn(pnl.monthly)+'，今年 '+periodReturn(pnl.yearly));
  } else summary.push('暂缺完整估值或总资产非正，无法计算配置和收益率。');
  if (health.length) summary.push(health.join('，'));
  return {usable,total,invested,holdings,top,fx,scenarios,summary:summary.join('\n')};
}

export type Brief = ReturnType<typeof portfolioBrief>;

export function stress(brief:Brief,index:number,drop:number) {
  const selected = brief.scenarios[index];
  if (!brief.usable || !selected || !(drop>=0 && drop<=100)) return;
  const change = -selected.value*drop/100;
  const impact = 100*change/brief.total;
  return {change,impact,description:'仅假设'+selected.alias+'下跌 '+drop+'%，其余不变，总资产变动 '+percent(impact)+'。'};
}
