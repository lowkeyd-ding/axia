'use client';

import Link from 'next/link';
import { useState, type PointerEvent } from 'react';
import type { Snapshot } from '@/types';
import { getBusinessDate, ledgerDate, shiftDate } from '@/lib/businessDate';
import { formatCurrency } from '@/utils/format';
import Icon from './Icon';
import { periodEnds } from '@/lib/marketHistory';
import { netReturnSeries, type TrendRange, type ReturnObservation } from '@/lib/returnTrend';
import { getPnLColor } from '@/config/colors';

const ranges = [
  ['1周', 7], ['1月', 30], ['3月', 90], ['今年', 'ytd'], ['1年', 365], ['全部', 0],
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

function Curve({ points, net }: { points: ReturnType<typeof assetSeries>; net: boolean }) {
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
  const label = point.date + '  ' + formatCurrency(point.value, 'CNY', {showSign:net});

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
    <input type="range" aria-label={net ? "查看各日累计净收益" : "查看各日总资产"} aria-valuetext={label} min={0} max={plot.length-1}
      value={index} onChange={e=>setSelected(Number(e.target.value))}
      onFocus={()=>setSelected(plot.length-1)} onBlur={()=>setSelected(null)}/>
  </div>;
}

export default function AssetTrend({ records, current, returns, loading }: {
  records: RecordPoint[];
  current: number;
  returns?: ReturnObservation[];
  loading?: boolean;
}) {
  const [selection, setDays] = useState<TrendRange>();
  const [mode, setMode] = useState<'net' | 'assets'>();
  const today = getBusinessDate();
  const assets = assetSeries(records, current, today);
  const yearEnd = periodEnds(today)[2];
  const days = selection ?? (returns?.some(p=>p.date===yearEnd) ? 'ytd' : 365);
  const since = days==='ytd' ? yearEnd : shiftDate(today, -days);
  const net = mode ? mode === 'net' : Boolean(loading || returns?.length || (returns && assets.length < 2));
  const result = netReturnSeries(returns ?? [], today, days);
  const points = net ? result.points : days ? assets.filter(p => p.date >= since) : assets;
  const available = net ? Boolean(returns?.length) : assets.length >= 2;
  const gain = points.at(-1)?.value ?? NaN;

  return <figure className="trend" aria-label={net ? '累计净收益走势' : '总资产走势，含出入金'}>
    {returns && <div className="trend-heading">
      <div role="group" aria-label="图表指标">
        <button aria-pressed={net} onClick={()=>setMode('net')}>累计净收益</button>
        <button aria-pressed={!net} onClick={()=>setMode('assets')}>总资产</button>
      </div>
      {net && points.length >= 2 && <b className={getPnLColor(gain)}>
        {result.excluded.length>0 && <span className="mr-2 text-xs font-normal text-amber-700">部分收益</span>}
        {formatCurrency(gain,'CNY',{showSign:true})}
      </b>}
    </div>}
    {net && loading ? <p className="trend-empty" role="status">正在用历史行情回算收益…</p> :
      !available ? net ? <p className="trend-empty">缺少可核对的持仓日期、价格或汇率。补齐数据后会自动生成走势。</p> :
        <Link href="/snapshots" className="trend-empty">
          <Icon name="snapshot" size={20}/>保存不同日期的资产快照后，可查看总资产走势<Icon name="right" size={15}/>
        </Link> :
      <>
        {points.length >= 2 ? <>
          <Curve key={String(net)+days} points={points} net={net}/>
          <figcaption><time>{points[0].date}</time>{net ? '已扣除净入金' : '总资产走势 · 含出入金'}<time>{points.at(-1)!.date}</time></figcaption>
        </> : <div className="curve flex items-center justify-center text-sm text-zinc-500">
          {days==='ytd' && net ? '缺少可核对的上年末基准，' : '该时段记录不足，'}<button className="text-blue-600" onClick={()=>setDays(0)}>查看全部</button>
        </div>}
        <div className="trend-ranges" role="group" aria-label="走势区间">
          {ranges.map(([label, length]) => <button key={length} aria-pressed={length===days}
            title={length==='ytd' ? '以上年末为基准' : length ? '近'+length+'天' : '全部记录'} onClick={()=>setDays(length)}>{label}</button>)}
        </div>
        {net && points.length >= 2 && <details className="mt-2 text-xs leading-5 text-zinc-500">
          <summary className="cursor-pointer">
            {result.excluded.length > 0 && <span className="text-amber-700">已跳过 {result.excluded.length} 项 · </span>}
            {days && points[0].date>since ? '仅从 '+points[0].date+' 起 · ' : ''}
            {days==='ytd' ? '今年' : days===365 ? '近 365 天' : '自动回算'} · 今日按账本现价估算
          </summary>
          <p>按图中首日归零，扣除出入金和首次录入的本金。近一年使用交易、历史行情和汇率，更早的日期依赖已有快照。未记录的交易和分红无法还原。</p>
          {result.excluded.length > 0 && <p className="break-words">未计入 {result.excluded.join('、')}</p>}
          {result.omitted > 0 && <p>另有 {result.omitted} 个日期的可估值范围不同，已省略。</p>}
        </details>}
      </>}
  </figure>;
}
