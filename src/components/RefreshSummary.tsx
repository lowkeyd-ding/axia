import { outcomeLabels, type RefreshReport } from '@/lib/refreshHoldings';

export default function RefreshSummary({ report }: { report: RefreshReport | string | null }) {
  if (!report) return null;
  if (typeof report === 'string') return <p role="status" className="my-2 text-xs text-amber-800">{report}</p>;
  const rows = [...report.details].sort((a, b) => Number(b.status === 'failed') - Number(a.status === 'failed'));
  return (
    <section className="my-3 min-w-0 rounded-xl border border-blue-100 bg-blue-50/50 px-3 py-2 text-xs leading-5 text-slate-700">
      <p role="status">{report.message}</p>
      {rows.length > 0 && <details className="mt-1">
        <summary className="cursor-pointer text-blue-700">查看全部 {rows.length} 笔明细</summary>
        <ul className="mt-2 max-h-72 divide-y divide-blue-100 overflow-y-auto rounded-lg bg-white px-3">
          {rows.map(row => (
            <li key={row.id} className="py-2">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0 break-all font-medium">{row.name}（{row.symbol}） · {row.account}</span>
                <span className={row.status === 'failed' ? 'text-amber-800' : 'text-blue-700'}>{outcomeLabels[row.status]}</span>
              </div>
              <p className="break-words text-slate-500">{row.reason}</p>
            </li>
          ))}
        </ul>
      </details>}
    </section>
  );
}
