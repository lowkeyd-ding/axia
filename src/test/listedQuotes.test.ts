// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { GET as funds } from '@/app/api/fund-price/route';
import { GET as stocks } from '@/app/api/price/route';

afterEach(() => vi.unstubAllGlobals());

it.each([funds, stocks])('uses Tencent listed prices with the source time on both routes (%#)', async get => {
  const line = (ticker: string) => 'v_' + ticker + '="' +
    ['1','REIT',ticker.slice(2),9.445,9.4,9.41,30,...Array(23).fill(''),'20241224102209'].join('~') + '";';
  const fetch = vi.fn(async () => new Response(line('sz180601') + line('sh510300')));
  vi.stubGlobal('fetch', fetch);
  const data = await (await get(new NextRequest('https://test.local/api/price?symbols=180601,510300'))).json();
  expect(fetch).toHaveBeenCalledWith('https://qt.gtimg.cn/q=sz180601,sh510300', expect.anything());
  expect(data.prices).toHaveLength(2);
  expect(data.prices[0]).toMatchObject({
    price: 9.445, symbol: '180601', source: 'fund', timestamp: '2024-12-24T10:22:09+08:00',
  });
});

it('uses the other provider only for missing rows and rejects ticker mismatches', async () => {
  const fetch = vi.fn(async (url: string) => url.includes('gtimg')
    ? new Response(null, { status: 502 })
    : Response.json({ data: { f43:9445, f59:3, f57:'159915', f60:9400, f86:1700000000 } }));
  vi.stubGlobal('fetch', fetch);
  const data = await (await funds(new NextRequest('https://test.local/api/fund-price?symbols=159915,159916'))).json();
  expect(data.prices).toHaveLength(1);
  expect(data.prices[0]).toMatchObject({ symbol:'159915', price:9.445, sourceLabel:expect.stringContaining('东方财富') });
  expect(data.errors[0]).toContain('159916');
});
