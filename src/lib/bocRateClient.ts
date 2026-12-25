export interface BOCHkdSellRate {
  date: string;
  rate: number;
  source: 'boc';
  reference?: number;
  publishedAt?: string;
}

const names = { HKD: '港币', USD: '美元', EUR: '欧元', GBP: '英镑', JPY: '日元' };
type BankRates = Partial<Record<keyof typeof names, BOCHkdSellRate>>;

export function parseBocRates(html: string): BankRates {
  const rates: BankRates = {};
  for (const table of html.match(/<table\b[^>]*>[\s\S]*?<\/table>/gi) ?? []) {
    const rows = Array.from(table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), row =>
      Array.from(row[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi), cell =>
        cell[1].replace(/<[^>]+>/g, '').trim()));
    const headers = rows.find(row => row.includes('货币名称') && row.includes('现汇卖出价'));
    if (!headers) continue;
    for (const code of Object.keys(names) as (keyof typeof names)[]) {
      if (rates[code]) continue;
      const rowData = rows.find(row => row[headers.indexOf('货币名称')] === names[code]);
      if (!rowData) continue;
      const rawRate = Number(rowData[headers.indexOf('现汇卖出价')]);
      const date = rowData[headers.indexOf('发布日期')]?.match(/^\d{4}[\/-]\d{2}[\/-]\d{2}/)?.[0];
      if (!date || !Number.isFinite(rawRate) || rawRate <= 0) continue;
      const reference = Number(rowData[headers.indexOf('中行折算价')]);
      const time = (rowData[headers.indexOf('发布时间')] || rowData[headers.indexOf('发布日期')]).match(/\d{2}:\d{2}:\d{2}/)?.[0];
      const day = date.replaceAll('/', '-');
      rates[code] = { date: day, rate: Number((rawRate / 100).toFixed(10)), source: 'boc',
        ...(reference > 0 && Number.isFinite(reference) ? { reference: Number((reference / 100).toFixed(10)) } : {}),
        ...(time ? { publishedAt: day + ' ' + time } : {}),
      };
    }
  }
  return rates;
}

export function parseBocHtml(html: string): BOCHkdSellRate | null {
  return parseBocRates(html).HKD ?? null;
}

export async function fetchBocRates(): Promise<BankRates> {
  try {
    const response = await fetch('https://www.boc.cn/sourcedb/whpj/', {
      headers: {
        Referer: 'https://www.boc.cn/',
        'User-Agent': 'Mozilla/5.0',
      },
      signal: AbortSignal.timeout(4000), cache: 'no-store',
    });

    return response.ok ? parseBocRates(await response.text()) : {};
  } catch {
    return {};
  }
}
