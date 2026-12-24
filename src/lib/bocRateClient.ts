export interface BOCHkdSellRate {
  date: string;
  rate: number;
  source: 'boc';
  reference?: number;
  publishedAt?: string;
}

const CACHE_DURATION = 5 * 60 * 1000;
let cachedRate: { value: BOCHkdSellRate; timestamp: number } | null = null;

export function parseBocHtml(html: string): BOCHkdSellRate | null {
  for (const table of html.match(/<table\b[^>]*>[\s\S]*?<\/table>/gi) ?? []) {
    const rows = Array.from(table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), row =>
      Array.from(row[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi), cell =>
        cell[1].replace(/<[^>]+>/g, '').trim()));
    const headers = rows.find(row => row.includes('货币名称') && row.includes('现汇卖出价'));
    if (!headers) continue;
    const hkd = rows.find(row => row[headers.indexOf('货币名称')] === '港币');
    if (!hkd) continue;
    const rawRate = Number(hkd[headers.indexOf('现汇卖出价')]);
    const date = hkd[headers.indexOf('发布日期')]?.match(/^\d{4}[\/-]\d{2}[\/-]\d{2}/)?.[0];
    if (!date || !Number.isFinite(rawRate) || rawRate <= 0) return null;
    const reference = Number(hkd[headers.indexOf('中行折算价')]);
    const time = (hkd[headers.indexOf('发布时间')] || hkd[headers.indexOf('发布日期')]).match(/\d{2}:\d{2}:\d{2}/)?.[0];
    const day = date.replaceAll('/', '-');
    return { date: day, rate: Number((rawRate / 100).toFixed(10)), source: 'boc',
      ...(reference > 0 && Number.isFinite(reference) ? { reference: Number((reference / 100).toFixed(10)) } : {}),
      ...(time ? { publishedAt: day + ' ' + time } : {}),
    };
  }
  return null;
}

export async function fetchBocHkdSellRate(): Promise<BOCHkdSellRate | null> {
  const now = Date.now();
  if (cachedRate && (now - cachedRate.timestamp) < CACHE_DURATION) {
    return cachedRate.value;
  }

  try {
    const response = await fetch('https://www.boc.cn/sourcedb/whpj/', {
      headers: {
        Referer: 'https://www.boc.cn/',
        'User-Agent': 'Mozilla/5.0',
      },
      signal: AbortSignal.timeout(6000), cache: 'no-store',
    });

    if (!response.ok) return null;
    const html = await response.text();
    const rate = parseBocHtml(html);
    if (rate) {
      cachedRate = { value: rate, timestamp: now };
      return rate;
    }
  } catch {
    return null;
  }

  return null;
}
