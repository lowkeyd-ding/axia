import { parseBocHtml } from '@/lib/bocRateClient';
import { fetchSymbol } from '@/lib/externalPriceApi';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openLedger, useAppStore } from '@/lib/store';
import { localDateTimeInput } from '@/lib/businessDate';
import { formatCurrency } from '@/utils/format';
import { refreshPricesByType } from '@/lib/priceApi';

describe('独立本机账本', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('does not read the shared cache, upload changes or lose cash on reload', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.useFakeTimers();
    localStorage.setItem('axia-storage', JSON.stringify({ state: { accounts: [{id: 'other'}] }, version: 0 }));
    await openLedger(true);
    expect(useAppStore.getState().accounts).toHaveLength(0);
    useAppStore.getState().addAccount({ name: '人民币', type: 'bank', currency: 'CNY', balance: 500 });
    const saved = localStorage.getItem('axia-local-v1')!;
    useAppStore.getState().resetAll();
    localStorage.setItem('axia-local-v1', saved);
    await openLedger(true);
    expect(useAppStore.getState().accounts[0].balance).toBe(500);
    expect(await useAppStore.getState().forceSyncNow()).toBe(false);
    expect(await useAppStore.getState().loadFromCloud()).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetch).not.toHaveBeenCalled();
    expect(localStorage.getItem('axia-storage')).toContain('other');
  });

  it('backfills a missing lot only once when hydration runs twice before timers fire', async () => {
    vi.useFakeTimers();
    const position = {
      id: 'legacy-position', accountId: 'a', symbol: '600519', assetType: 'stock',
      quantity: 10, avgCost: 100, currentPrice: 120, buyDate: '2024-04-01',
    };
    localStorage.setItem('axia-local-v1', JSON.stringify({
      state: { positions: [position], lots: [], trades: [] }, version: 0,
    }));
    await openLedger(true);
    await openLedger(true);
    await vi.runOnlyPendingTimersAsync();
    expect(useAppStore.getState().lots).toMatchObject([{
      positionId: position.id, quantity: 10, remainingQuantity: 10, price: 100,
      executedAt: '2024-04-01T00:00:00.000Z',
    }]);
    useAppStore.getState().resetAll();
  });

  it('reads the HKD sell column on the correct row, ignoring footer numbers', () => {
    const table = '<table><tr><th>货币名称</th><th>现汇买入价</th><th>现汇卖出价</th><th>发布日期</th></tr>' +
      '<tr><td>港币</td><td>85.46</td><td>85.8</td><td class="date">2026/12/23 06:40</td></tr></table>';
    expect(parseBocHtml(table + '现汇卖出价 4')).toEqual({ date:'2026-12-23', source:'boc', rate:0.858 });
    expect(parseBocHtml('港币 现汇卖出价 4')).toBeNull();
  });

  it('labels the previous close when no shares have traded yet', async () => {
    const body = 'var hq_str_sh600519="' + ['Stock',0,123,0,...Array(26).fill(0),'2026-12-23','09:00:00'].join(',') + '";';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok:true, arrayBuffer: async () => new TextEncoder().encode(body).buffer }));
    expect(await fetchSymbol('600519')).toMatchObject({ price:123, dataTier:'cached', sourceLabel:'暂无成交，使用昨收价' });
  });

  it('keeps the sign of a loss', () => {
    expect(formatCurrency(-50)).toContain('-');
    expect(formatCurrency(-50, 'CNY', { showSign: true })).toContain('-');
  });

  it('round trips the local input minute without shifting the trade time', () => {
    const date = new Date(2026, 11, 23, 5, 30);
    expect(new Date(localDateTimeInput(date)).getTime()).toBe(date.getTime());
  });

  it('rejects unrelated, stale, placeholder and invalid quotes', async () => {
    const quotes = [
      {symbol: '000002', price: 125},
      {symbol: '600519', price: 80, dataTier: 'stale'},
      {symbol: '600519', price: 120, source: 'manual'},
      {symbol: '600519', price: -1},
    ];
    for (const quote of quotes) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ prices: [quote] }) }));
      const result = await refreshPricesByType(['600519'], ['stock']);
      expect(result.success).toBe(false);
      expect(result.prices).toHaveLength(0);
    }
  });
});
