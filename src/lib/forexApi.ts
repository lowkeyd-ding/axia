/**
 * Client-side Sina Finance forex API.
 * Returns forex sell rates: 1 unit foreign currency = X CNY.
 */

const SINA_CODES = [
  { code: 'HKD', sina: 'fx_shkdcny' },
  { code: 'USD', sina: 'fx_susdcny' },
  { code: 'EUR', sina: 'fx_seurcny' },
  { code: 'JPY', sina: 'fx_sjpycny' },
  { code: 'GBP', sina: 'fx_sgbpcny' },
] as const;

export interface RateResult {
  code: string;
  rate: number;
  date: string;
  updateTime: string;
}

function quoteDate(fields: string[]) {
  // Current format separates Shanghai time (0) and the quote date (17).
  // Older rows carry the entire timestamp in the first field.
  const date = fields[17]?.trim();
  if (date) return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined;
  const parts = fields[0]?.match(/^(\d{1,2})\/([A-Za-z]{3})\/(\d{4})\s/);
  if (!parts) return;
  const month = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(parts[2].toLowerCase()) + 1;
  if (month) return [parts[3], String(month).padStart(2, '0'), parts[1].padStart(2, '0')].join('-');
}

export async function fetchSinaForexRates(): Promise<RateResult[]> {
  const sinaList = SINA_CODES.map(c => c.sina).join(',');
  try {
    const res = await fetch(`https://hq.sinajs.cn/list=${sinaList}`, {
      headers: {
        Referer: 'https://finance.sina.com.cn/',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      },
      signal: AbortSignal.timeout(2200), cache: 'no-store',
    });

    if (!res.ok) throw new Error(`Sina HTTP ${res.status}`);

    const text = await res.text();
    const results: RateResult[] = [];
    const lines = text.trim().split('\n');

    for (const line of lines) {
      const match = line.match(/hq_str_fx_s(\w+)cny="([^"]+)"/);
      if (!match) continue;

      const rawCode = match[1].toUpperCase();
      const currencyMap: Record<string, string> = {
        HKD: 'HKD',
        USD: 'USD',
        EUR: 'EUR',
        JPY: 'JPY',
        GBP: 'GBP',
      };
      const code = currencyMap[rawCode];
      if (!code) continue;

      const fields = match[2].split(',');
      const date = quoteDate(fields);
      if (!date) continue;
      const sellRate = Number(fields[2]);
      if (Number.isFinite(sellRate) && sellRate > 0) {
        results.push({
          code,
          rate: sellRate,
          date,
          updateTime: fields[17]?.trim() ? [date, fields[0]].filter(Boolean).join(' ') : fields[0],
        });
      }
    }

    return results;
  } catch (error) {
    console.error('[forexApi] Sina fetch failed:', error);
    return [];
  }
}
