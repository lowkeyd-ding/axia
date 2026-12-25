import { fetchFundFromEastMoney, type PriceData } from '../externalPriceApi';
import { quoteMeta } from '../priceApi';
import { isDay } from '../marketHistory';

function ticker(code: string) {
  return (code.length === 5 ? 'hk' : /^[56]/.test(code) ? 'sh' : 'sz') + code;
}

// Tencent uses compact Shanghai timestamps for A shares and slash-separated HK times.
export function parseSpotQuotes(text: string, symbols: string[]) {
  const wanted = new Set(symbols);
  const quotes = new Map<string, PriceData>();
  for (const [, key, line] of text.matchAll(/v_((?:sh|sz|hk)\d{5,6})="([^"]*)"/g)) {
    const fields = line.split('~');
    const symbol = fields[2];
    if (!wanted.has(symbol) || ticker(symbol) !== key) continue;
    const price = Number(fields[3]);
    const prevClose = Number(fields[4]);
    const time = fields[30]?.replace(/[/ :]/g, '');
    if (!Number.isFinite(price) || price <= 0 || !(prevClose > 0) ||
        !Number.isFinite(prevClose) || !/^\d{14}$/.test(time)) continue;
    const timestamp = time.replace(/^(.{4})(..)(..)(..)(..)(..)$/, '$1-$2-$3T$4:$5:$6+08:00');
    if (!isDay(timestamp.slice(0, 10)) || !(Date.parse(timestamp) <= Date.now() + 60000)) continue;
    const change = price - prevClose;
    const positive = (field: string) => Number.isFinite(+field) && +field > 0 ? +field : undefined;
    const previous = Number(fields[6]) === 0 && price === prevClose;
    quotes.set(symbol, {
      symbol, name: fields[1], price, prevClose, change, changePercent: change / prevClose * 100,
      open: positive(fields[5]), high: positive(fields[33]), low: positive(fields[34]),
      timestamp, source: 'realtime', dataTier: previous ? 'cached' : 'realtime',
      sourceLabel: previous ? '腾讯证券 · 暂无成交，使用昨收价' : '腾讯证券',
    });
  }
  return quotes;
}

export async function fetchTencentQuotes(symbols: string[]) {
  if (symbols.length) {
    try {
      const response = await fetch('https://qt.gtimg.cn/q=' + symbols.map(ticker).join(','), {
        cache: 'no-store', signal: AbortSignal.timeout(2500),
        headers: { Referer: 'https://gu.qq.com/', 'User-Agent': 'Mozilla/5.0' },
      });
      if (response.ok) {
        return parseSpotQuotes(new TextDecoder('gbk').decode(await response.arrayBuffer()), symbols);
      }
    } catch {
      // Missing rows, timeouts and invalid payloads fall through to the other feeds.
    }
  }
  return new Map<string, PriceData>();
}

// Both API routes use the same exchange quote and timestamp, including for
// legacy positions that were recorded as stocks. Never substitute OTC NAV.
export async function listedFundQuote(symbol: string, primary?: PriceData) {
  const row = primary ?? await fetchFundFromEastMoney(symbol);
  if (!row) return null;
  const meta = quoteMeta(row);
  return {
    ...row, name: row.name || symbol, source: 'fund' as const,
    dataTier: meta.tier, sourceLabel: meta.source,
  };
}
