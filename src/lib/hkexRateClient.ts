import type { HkexSettlementRates } from './fx';
import { getBusinessDate } from './businessDate';

const URL = 'https://www.szse.cn/szhk/hkbussiness/exchangerate/index.html';

// Never infer settlement from column order, a reference price or a calendar weekday.
export function parseSzseRatePage(html: string, day?: string): HkexSettlementRates | null {
  const pairs: HkexSettlementRates[] = [];
  for (const table of html.match(/<table\b[^>]*>[\s\S]*?<\/table>/gi) ?? []) {
    const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(row =>
      [...row[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(cell=>cell[1].replace(/<[^>]+>|&nbsp;|\s/g,'')));
    const labels = rows.find(row=>row.some(label=>label.includes('结算') && label.includes('买入')));
    if (!labels) continue;
    const index=(side:string)=>labels.findIndex(l=>l.includes('结算') && l.includes(side) && !l.includes('参考'));
    const dateIndex=labels.findIndex(l=>l.includes('日期') || l.includes('交易日'));
    for (const row of rows) {
      const date=row[dateIndex]?.replaceAll('/','-');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date>getBusinessDate() || (day && date!==day)) continue;
      const bid=Number(row[index('买入')]), ask=Number(row[index('卖出')]);
      if (bid>0 && ask>0 && bid<2 && ask<2) pairs.push({date,bid,ask});
    }
  }
  return pairs.sort((a,b)=>b.date.localeCompare(a.date))[0] ?? null;
}

export async function getHkexSettlementRate(day?: string) {
  try {
    const response=await fetch(URL,{signal:AbortSignal.timeout(6000),cache:'no-store'});
    const rate=response.ok ? parseSzseRatePage(await response.text(),day) : null;
    if (rate) return { rate,source:'szse' };
  } catch { /* No fabricated or undated settlement rates. */ }
  return {rate:null,source:'unavailable'};
}
