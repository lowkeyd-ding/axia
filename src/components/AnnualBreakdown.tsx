import { periodEnds } from '@/lib/marketHistory';
import type { PeriodLine, PeriodPnL } from '@/lib/periodPnL';
import { formatCurrency } from '@/utils/format';
import { getPnLColor } from '@/config/colors';

export default function AnnualBreakdown({today,lines,total}:{
  today:string; lines:PeriodLine[]; total:PeriodPnL;
}) {
  if (!lines.length) return null;
  return <details className="mt-3 text-xs leading-5 text-zinc-600">
    <summary className="cursor-pointer text-blue-700">核对今年收益 · {periodEnds(today)[2]} 至 {today}</summary>
    <p className="mt-2">按人民币计算，每项净收益等于期末估值减期初估值，再加现金调整。持仓调整包括卖出、分红，扣除买入、费用和录入本金。现金行单独扣除净入金。</p>
    {lines.some(row=>row.basis.includes('录入本金')) && <p className="mt-1 text-amber-700">
      若年内录入的是去年已持有的资产，请核对实际买入日。用录入日作买入日会按录入成本计算。</p>}
    <ul className="mt-2 divide-y divide-zinc-100">
      {lines.map((row,i)=><li key={i} className="py-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="break-all font-medium text-zinc-900">{row.label}</span>
          {row.issue ? <span className="text-amber-700">已跳过 · {row.issue}</span> :
            <strong className={getPnLColor(row.gain)}>{formatCurrency(row.gain)}</strong>}
        </div>
        {row.basis && <p>{row.basis}</p>}
        <div className="flex flex-wrap gap-x-4 tabular-nums">
          <span>期初 {formatCurrency(row.opening)}</span>
          <span>期末 {formatCurrency(row.ending)}</span>
          <span>现金调整 {formatCurrency(row.adjustment,'CNY',{showSign:true})}</span>
        </div>
      </li>)}
    </ul>
    <p className="border-t border-zinc-100 pt-2 text-right font-semibold">
      {total.excluded?.length ? '已计入部分' : '今年净收益'}　{formatCurrency(total.change)}
    </p>
  </details>;
}
