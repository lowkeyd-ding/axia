import { getBusinessDate } from './businessDate';
import { lastSessionOnClosure } from './marketClosures';
import { stockCode } from './stockCode';
import type { Position } from '@/types';

// HKEX CT/075/25 and CT/077/26. Include the closing auction on half days.
const halfDays = new Set(['2026-02-16','2026-12-24','2026-12-31','2027-02-05','2027-12-24','2027-12-31']);

export function observationMs(value: string) {
  const time = value.replaceAll('/', '-');
  return Date.parse(/^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)?$/.test(time)
    ? time.replace(' ', 'T') + '+08:00' : time);
}

// Age measures time since the source's quote, including time spent on the
// page. It cannot measure provider latency separately from inactivity.
export function hkQuoteTime(p: Pick<Position,'assetType'|'symbol'|'quote'>, now: number) {
  const {quote} = p;
  const code = stockCode(p.symbol);
  if (p.assetType !== 'stock' || !/^\d{5}$/.test(code) || !quote ||
      !['realtime','delayed','cached'].includes(quote.tier)) return;
  const time = observationMs(quote.timestamp || '');
  if (!Number.isFinite(time) || time > now || quote.source?.includes('获取时间')) {
    return {label:'报价时间待核对', delayed:false};
  }
  const date = getBusinessDate(new Date(now));
  const minute = Math.floor(now/60000 + 480) % 1440;
  const age = Math.floor((now-time)/60000);
  const closed = lastSessionOnClosure(code,'stock',date) || minute >= (halfDays.has(date) ? 730 : 970);
  const previous = getBusinessDate(new Date(time)) < date || quote.tier === 'cached';
  const pause = closed ? '已休市' : minute < 560 ? '开市前' :
    !halfDays.has(date) && minute >= 720 && minute < 780 ? '午休' : '';
  if (pause || previous) {
    const ageLabel = age >= 1440 ? Math.floor(age/1440)+' 天前' : age ? age+' 分钟前' : '不足 1 分钟前';
    return {label:(pause || '上次行情')+' · '+ageLabel, delayed:false};
  }
  return age >= 1 ? {label:'延时 '+age+' 分钟',delayed:true} : {label:'实时 · 不足 1 分钟',delayed:false};
}
