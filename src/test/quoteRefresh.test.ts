import { afterEach, expect, it, vi } from 'vitest';
import { parseBocRates } from '@/lib/bocRateClient';
import { convertToAccountCNY, emptyRates, forValuation, getFxRates, rateOf, retainToday } from '@/lib/fx';
import { getExchange } from '@/lib/externalPriceApi';
import { detectAssetType } from '@/lib/symbolLookup';
import { parseSpotQuotes } from '@/lib/server/spotQuotes';
import { refreshPricesByType } from '@/lib/priceApi';
import { getBusinessDate, shiftDate } from '@/lib/businessDate';
import { applyQuote } from '@/lib/refreshHoldings';
import { useAppStore } from '@/lib/store';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('uses the reference, in CNY per unit, for each bank row', () => {
  const rows = parseBocRates('<table><tr><th>货币名称</th><th>现汇卖出价</th><th>中行折算价</th><th>发布日期</th></tr>' +
    '<tr><td>美元</td><td>751</td><td>750</td><td>2026/12/23</td></tr>' +
    '<tr><td>港币</td><td>86</td><td>85</td><td>2026/12/23</td></tr>' +
    '<tr><td>日元</td><td>4.2</td><td>4</td><td>2026/12/23</td></tr></table>');
  expect(rows.HKD?.reference).toBe(.85);
  expect(rows.USD?.reference).toBe(7.5);
  expect(rows.JPY?.reference).toBe(.04);
});

it('keeps good rates independently and never rolls the live cache across days', () => {
  const asOf = '2026-12-23';
  const old = { ...emptyRates(), HKD: .86, USD: 7, asOf };
  const next = { ...emptyRates(), HKD: .85, asOf };
  expect(retainToday(next, old, asOf)).toMatchObject({ HKD: .85, USD: 7 });
  expect(retainToday(next, old, '2026-12-24').HKD).toBeNaN();
});

it('recovers HKD valuation from dated inverse daily rates without locking them into trades', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const day = getBusinessDate();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('frankfurter')
    ? Response.json({ date: shiftDate(day, -1), amount: 1, base: 'CNY', rates: { HKD: 1.25, USD: .125 } })
    : new Response(null, { status: 503 })));
  const rates = await getFxRates();
  const display = forValuation(rates);
  expect(rateOf(rates, 'HKD')).toBeNaN();
  expect(convertToAccountCNY(10 * 200, 'HKD', 'CNY', display)).toBe(1600);
  expect(display.sources?.HKD).toContain(shiftDate(day, -1));
  expect(display.USD).toBe(8);
  expect(forValuation(rates, shiftDate(day, 5)).HKD).toBeNaN();
  expect(forValuation(rates, shiftDate(day, -2)).HKD).toBeNaN();
});

it('keeps 301 and 003 stocks out of the OTC route', () => {
  for (const code of ['301001', '003001', '000538']) {
    expect(getExchange(code)).toBe('SZ');
    expect(detectAssetType(code)).toBe('stock');
  }
  expect(getExchange('110022')).toBe('FUND_OTC');
});

it('checks market, ticker and timestamp in batch responses', () => {
  const line = (key: string, symbol: string, date: string) =>
    'v_' + key + '="' + ['1','name',symbol,150,100,110,20,...Array(23).fill(''),date].join('~') + '";';
  const text = line('hk00700','00700','2024/01/02 16:05:01') +
    line('sh600519','600519','20240102150100') + line('sh301001','301001','20240102150100') +
    line('hk03690','00700','20240102150100') + line('sz000001','000001','invalid');
  const quotes = parseSpotQuotes(text, ['00700', '600519', '301001', '03690', '000001']);
  expect(quotes.size).toBe(2);
  expect(quotes.get('00700')).toMatchObject({ timestamp:'2024-01-02T16:05:01+08:00', price:150 });
});

it('deduplicates HK aliases, isolates unsupported codes and keeps valid rows of a partial batch', async () => {
  const fetch = vi.fn(async () => Response.json({ prices: [
    { symbol:'00700', price:200, source:'realtime' }, { symbol:'301001', price:0 },
  ] }));
  vi.stubGlobal('fetch', fetch);
  const result = await refreshPricesByType(['700','0700.HK','HK00700','SZ301001','bad?'],Array(5).fill('stock'));
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledWith('/api/price?symbols=00700,301001',expect.anything());
  expect(result.prices).toHaveLength(1);
  expect(result.errorDetails).toHaveLength(2);
});

it('refuses to replace a newer quote with a delayed reply', () => {
  const h = { id:'h', symbol:'00700', accountId:'a', name:'test', assetType:'stock' as const,
    quantity:10, avgCost:80, currentPrice:200, createdAt:'2024-01-01', updatedAt:'2024-01-01',
    quote:{ timestamp:'2024-01-02T11:00:00+08:00', source:'test', tier:'realtime' } };
  const old = useAppStore.getState().positions;
  useAppStore.setState({ positions:[h] });
  try {
    expect(applyQuote(h, { symbol:h.symbol, assetType:h.assetType, price:100, source:'realtime',
      timestamp:'2024-01-02 10:59:59', change:0, changePercent:0 })).toBe(false);
    expect(useAppStore.getState().positions[0].currentPrice).toBe(200);
  } finally {
    useAppStore.setState({ positions:old });
  }
});
