'use client';

import { useEffect, useState } from 'react';
import { formatBusinessDateTime } from '@/lib/businessDate';
import { hkQuoteTime, observationMs } from '@/lib/hkQuoteTime';
import type { Position } from '@/types';

export function useQuoteClock(positions: Position[]) {
  const [now,setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const frame = window.requestAnimationFrame(tick);
    const timer = window.setInterval(tick,15000);
    document.addEventListener('visibilitychange',tick);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange',tick);
    };
  },[positions]);
  return now;
}

export function HKQuoteStatus({positions}:{positions:Position[]}) {
  const clock = useQuoteClock(positions);
  const rows = positions.flatMap(p => {
    const timing = hkQuoteTime(p,clock);
    if (!timing || !p.quote || !(p.quantity>0)) return [];
    return [{...timing, time:observationMs(p.quote.timestamp || '')}];
  });
  if (!rows.length) return null;
  const earliest = rows.sort((a,b) => a.time-b.time)[0];
  const delayed = rows.filter(r=>r.delayed).length;
  return <details className="mt-2 text-xs leading-5 text-zinc-500">
    <summary className={'cursor-pointer '+(delayed ? 'text-amber-700' : '')}>
      港股行情 · {delayed>0 && rows.length>1 ? delayed+' 笔延时 · ' : ''}
      {rows.length>1 ? '最早一笔 ' : ''}{earliest.label}
    </summary>
    {Number.isFinite(earliest.time) && <p>报价时间 {formatBusinessDateTime(new Date(earliest.time))}（北京时间）</p>}
    <p>仅统计有行情来源的港股。按报价距今的时间显示，不足 1 分钟标为实时，含页面停留时间。点击「刷新市值」重新取价。</p>
  </details>;
}
