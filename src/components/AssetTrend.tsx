'use client';

import Link from 'next/link';
import { useState, type PointerEvent } from 'react';
import type { Snapshot } from '@/types';
import { getBusinessDate, ledgerDate, shiftDate } from '@/lib/businessDate';
import { formatCurrency } from '@/utils/format';
import Icon from './Icon';

const ranges = [
  ['1周', 7], ['1月', 30], ['3月', 90], ['1年', 365], ['全部', 0],
] as const;

type RecordPoint = Pick<Snapshot, 'date' | 'totalValue' | 'dataQuality'>;

// One observation per Shanghai date. Live valuation takes priority over today's snapshot.
export function assetSeries(records: RecordPoint[], current: number, today: string) {
  const days = new Map<string, number>();
  for (const record of records) {
    const day = ledgerDate(record.date);
    if (day && day <= today && Number.isFinite(Date.parse(day)) && record.dataQuality?.complete !== false
      && Number.isFinite(record.totalValue) && !days.has(day)) days.set(day, record.totalValue);
  }
  if (Number.isFinite(current)) days.set(today, current);
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, value }));
}

function Curve({ points }: { points: ReturnType<typeof assetSeries> }) {
  const [selected, setSelected] = useState<number | null>(null);
  const values = points.map(p => p.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const start = Date.parse(points[0].date);
  const span = Date.parse(points.at(-1)!.date) - start;
  const plot = points.map(p => ({
    ...p,
    x: 100 * (Date.parse(p.date) - start) / span,
    y: high === low ? 50 : 91 - 82 * (p.value - low) / (high - low),
  }));
  const line = plot.map(p => p.x + ',' + p.y).join(' ');
  const index = Math.min(selected ?? plot.length - 1, plot.length - 1);
  const point = plot[index];
  const label = point.date + '  ' + formatCurrency(point.value);

  function inspect(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = 100 * (event.clientX - rect.left) / rect.width;
    setSelected(plot.reduce((best, p, i) => Math.abs(p.x - x) < Math.abs(plot[best].x - x) ? i : best, 0));
  }

  return <div className="curve" onPointerMove={inspect} onPointerDown={inspect}
    onPointerLeave={event => { if (event.pointerType !== 'touch') setSelected(null); }}>
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="trend-fill" x2="0" y2="1">
          <stop stopColor="#379cf3" stopOpacity=".32"/>
          <stop offset="1" stopColor="#379cf3" stopOpacity=".015"/>
        </linearGradient>
      </defs>
      <polygon points={'0,100 ' + line + ' 100,100'} fill="url(#trend-fill)"/>
      <polyline points={line} fill="none" stroke="#3397ee" strokeWidth="2.4" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
    </svg>
    <i style={{left:point.x+'%',top:point.y+'%'}}/>
    {selected !== null && <output>{label}</output>}
    <input type="range" aria-label="查看各日总资产" aria-valuetext={label} min={0} max={plot.length-1}
      value={index} onChange={e=>setSelected(Number(e.target.value))}
      onFocus={()=>setSelected(plot.length-1)} onBlur={()=>setSelected(null)}/>
  </div>;
}

export default function AssetTrend({ records, current }: { records: RecordPoint[]; current: number }) {
  const [days, setDays] = useState<number>(365);
  const today = getBusinessDate();
  const series = assetSeries(records, current, today);
  const since = shiftDate(today, -days);
  const points = days ? series.filter(p => p.date >= since) : series;
  if (series.length < 2) return <Link href="/snapshots" className="trend-empty">
    <Icon name="snapshot" size={20}/>保存不同日期的资产快照后，可查看总资产走势<Icon name="right" size={15}/>
  </Link>;

  return <figure className="trend" aria-label="总资产走势，含出入金">
    {points.length >= 2 ? <>
      <Curve key={days} points={points}/>
      <figcaption><time>{points[0].date}</time>总资产走势 · 含出入金<time>{points.at(-1)!.date}</time></figcaption>
    </> : <div className="curve flex items-center justify-center text-sm text-zinc-500">
      该时段记录不足，<button className="text-blue-600" onClick={()=>setDays(0)}>查看全部</button>
    </div>}
    <div className="trend-ranges" role="group" aria-label="走势区间">
      {ranges.map(([label, length]) => <button key={length} aria-pressed={length===days}
        title={length ? '近'+length+'天' : '全部记录'} onClick={()=>setDays(length)}>{label}</button>)}
    </div>
  </figure>;
}
