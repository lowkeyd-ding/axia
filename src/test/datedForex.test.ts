import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function quote(code: string, date: string, rate: string) {
  const fields = ['01:30:00', '', rate, ...Array(14).fill(''), date];
  return 'var hq_str_fx_s' + code + 'cny="' + fields.join(',') + '";';
}

it('uses Shanghai quote dates for non-HKD rates, retaining BOC priority for HKD', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-24T18:00:00Z'));
  const today = '2026-12-25';
  const rows = [
    quote('usd', today, '7.25'), quote('eur', '2026-12-24', '8.9'),
    quote('jpy', '', '0.05'), quote('gbp', '2026-12-26', '9.3'), quote('hkd', today, '0.9'),
  ];
  const bank = '<table><tr><th>货币名称</th><th>现汇卖出价</th><th>中行折算价</th><th>发布日期</th></tr>' +
    '<tr><td>港币</td><td>86</td><td>85</td><td>2026/12/25</td></tr>' +
    '<tr><td>欧元</td><td>810</td><td>800</td><td>2026/12/25</td></tr></table>';
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('sinajs')) return new Response(rows.join('\n'));
    if (url.includes('boc.cn')) return new Response(bank);
    return Response.json({ base:'CNY', amount:1, date:'2026-12-24', rates:{ JPY:20, GBP:0.125 } });
  }));
  const { getFxRates, rateOf, forValuation } = await import('@/lib/fx');
  const strict = await getFxRates();
  expect(strict).toMatchObject({ asOf: today, USD: 7.25, EUR: 8, HKD: 0.85 });
  expect(strict.sources?.USD).toContain(today);
  expect(strict.sources?.EUR).toContain('中行');
  const display = forValuation(strict);
  expect(display).toMatchObject({ JPY: 0.05, GBP: 8 });
  expect(rateOf(strict, 'JPY')).toBeNaN();
  expect(rateOf(strict, 'GBP')).toBeNaN();
});

it('rejects missing, malformed, future and prior dates without a same-day bank rate', async () => {
  const rows = [quote('usd','2000-01-01','7'),quote('eur','2999-01-01','8'),
    quote('jpy','bad-date','0.1'),quote('gbp','','9')];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('sinajs')
    ? new Response(rows.join('\n')) : new Response(null, { status:503 })));
  const { getFxRates, rateOf } = await import('@/lib/fx');
  const rates = await getFxRates();
  for (const code of ['USD','EUR','JPY','GBP']) expect(rateOf(rates, code)).toBeNaN();
});
