'use client';

import { useEffect, useMemo, useState } from 'react';
import { returnSeries } from '@/lib/performance';
import type { Snapshot, Transfer } from '@/types';
import { BENCHMARK_META, buildBenchmarkComparison, type BenchmarkComparisonResult, type BenchmarkSeriesPoint } from '@/lib/benchmark';

interface HistoryResponse { results?: Array<{ points?: Array<{ date: string; close: number }> }> }

export function useBenchmarkComparison(snapshots: Snapshot[], transfers: Transfer[]) {
  const [series, setSeries] = useState<BenchmarkSeriesPoint[]>([]);
  const [loadedRange, setLoadedRange] = useState('');
  const [error, setError] = useState<string | null>(null);
  const ordered = useMemo(() => [...snapshots].sort((a, b) => a.date.localeCompare(b.date)), [snapshots]);
  const start = ordered[0]?.date;
  const end = ordered.at(-1)?.date;

  const range = start + '/' + end;
  useEffect(() => {
    if (!start || !end || start >= end) return;
    const controller = new AbortController();
    fetch(`/api/history?symbols=000300.SH&start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`, { signal: controller.signal })
      .then((response) => response.ok ? response.json() as Promise<HistoryResponse> : Promise.reject(new Error('基准行情请求失败')))
      .then((body) => {
        if (controller.signal.aborted) return;
        setLoadedRange(range);
        setSeries((body.results?.[0]?.points || []).map((point) => ({ date: point.date, value: point.close })));
        setError(null);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setLoadedRange(range);
        setSeries([]);
        setError(reason instanceof Error ? reason.message : '基准行情请求失败');
      });
    return () => controller.abort();
  }, [start, end, range]);

  const comparison = useMemo<BenchmarkComparisonResult | null>(() => {
    if (ordered.length < 2 || series.length === 0) return null;
    const points = returnSeries(ordered, transfers);
    if (!points) return null;
    return buildBenchmarkComparison({
      benchmark: { ...BENCHMARK_META.find((item) => item.id === 'csi300')!, series, source: { name: '东方财富历史行情', url: 'https://quote.eastmoney.com/zs000300.html', updatedAt: new Date().toISOString() } },
      portfolioPoints: ordered.map((snapshot,i) => ({ date: snapshot.date, dateLabel: snapshot.date, portfolio: points[i] })),
      portfolioCurrency: 'CNY',
    });
  }, [ordered, series, transfers]);

  const loading = Boolean(start && end && start < end && loadedRange !== range);
  return { comparison: loadedRange === range ? comparison : null, error: loading ? null : error, loading };
}
