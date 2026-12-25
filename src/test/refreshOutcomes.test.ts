import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAppStore } from '@/lib/store';
import { refreshHoldings } from '@/lib/refreshHoldings';
import { lastSessionOnClosure } from '@/lib/marketClosures';
import { refreshPricesByType } from '@/lib/priceApi';
import type { Position } from '@/types';

const day = '2026-12-25';
const original = useAppStore.getState();
const previous = '2026-12-24T12:08:00+08:00';
const tick = '2026-12-24T11:59:59+08:00';
const current = day + 'T10:10:00+08:00';

function holding(symbol: string, index: number): Position {
  return {
    id: String(index), accountId: index === 3 ? 'b' : 'a', name: symbol, symbol, assetType: 'stock',
    avgCost: 15, quantity: 10, currentPrice: 20, createdAt: previous, updatedAt: previous,
    quote: { source: '原行情', tier: 'realtime', timestamp: previous },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(day + 'T10:15:00+08:00'));
});
afterEach(() => {
  useAppStore.setState(original);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('reconciles 15 holdings with a legacy stock REIT and duplicate HK positions on Christmas', async () => {
  const positions = ['180601','09999','03690','03690','00700','09988','00941','01810',
    '600519','000001','301001','000858','601318','300750','600036'].map(holding);
  useAppStore.setState({ positions, priceSnapshots: [] });
  const fetch = vi.fn(async (url: string) => {
    if (url === '/api/rates') return Response.json({ asOf: day, HKD: 0.85 });
    const codes = url.split('=')[1].split(',');
    return Response.json({ prices: codes.map(symbol => ({
      symbol, price: symbol.length === 5 ? 20 : 21, timestamp: symbol.length === 5 ? tick : current,
      source: symbol === '180601' ? 'fund' : 'realtime',
    })) });
  });
  vi.stubGlobal('fetch', fetch);
  const report = await refreshHoldings(positions);
  expect(report.counts).toEqual({ updated: 8, unchanged: 0, closed: 7, kept: 0, failed: 0 });
  expect(report.details).toHaveLength(15);
  expect(report.details.filter(row => row.symbol === '03690')).toHaveLength(2);
  expect(fetch).toHaveBeenCalledWith('/api/fund-price?symbols=180601', expect.anything());
  expect(useAppStore.getState().positions[0]).toMatchObject({ assetType: 'stock', currentPrice: 21, quantity: 10, avgCost: 15 });
  expect(useAppStore.getState().positions.slice(1,8)).toEqual(positions.slice(1,8));
  expect(useAppStore.getState().priceSnapshots).toHaveLength(8);
});

it('distinguishes identical, older conflicting, and missing prices on a trading day', async () => {
  const positions = ['600519','000001','301001'].map(holding);
  useAppStore.setState({ positions, priceSnapshots: [] });
  vi.stubGlobal('fetch', async (url: string) => Response.json(url === '/api/rates' ? { asOf: day } : {
    prices: [
      { symbol: '600519', price: 20, timestamp: tick, source: 'realtime' },
      { symbol: '000001', price: 9, timestamp: tick, source: 'realtime' },
    ],
  }));
  const report = await refreshHoldings(positions);
  expect(report.details.map(row => row.status)).toEqual(['unchanged','kept','failed']);
  expect(report.failed).toBe(1);
  expect(useAppStore.getState().positions).toEqual(positions);
  expect(useAppStore.getState().priceSnapshots).toHaveLength(0);
});

it('uses a single listed-fund request without changing either ledger type', async () => {
  const fetch = vi.fn(async () => Response.json({ prices: [
    { symbol: '180601', price: 10, timestamp: current, source: 'fund' },
  ] }));
  vi.stubGlobal('fetch', fetch);
  const result = await refreshPricesByType(['SZ180601', '180601'], ['stock', 'fund']);
  expect(result.prices?.map(p => p.assetType)).toEqual(['stock', 'fund']);
  expect(fetch).toHaveBeenCalledOnce();
});

it('retries a timed-out batch in smaller groups and reports only the failed group', async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce(Response.json({ prices: [{symbol: '600519', price: 20, source: 'realtime', timestamp:current}] }))
    .mockResolvedValueOnce(new Response(null, { status: 502 }));
  vi.stubGlobal('fetch', fetch);
  const result = await refreshPricesByType(['600519', '000001'], ['stock','stock']);
  expect(result.prices).toHaveLength(1);
  expect(result.errorDetails).toEqual([{symbol:'000001', assetType:'stock', reason:expect.stringContaining('502')}]);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('distinguishes full closures from half-days and does not treat OTC funds as listed', () => {
  expect(lastSessionOnClosure('03690', 'stock', day)).toBe('2026-12-24');
  expect(lastSessionOnClosure('03690', 'stock', '2026-12-24')).toBeUndefined();
  expect(lastSessionOnClosure('03690', 'stock', '2026-12-27')).toBe('2026-12-24');
  expect(lastSessionOnClosure('180601', 'fund', day)).toBeUndefined();
  expect(lastSessionOnClosure('180601', 'stock', '2027-01-02')).toBe('2026-12-31');
  expect(lastSessionOnClosure('000001', 'fund', '2026-12-27')).toBeUndefined();
});
