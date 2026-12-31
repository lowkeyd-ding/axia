import { isDay } from './marketHistory';
import { isListedFund, mainlandStock } from './stockCode';
/**
 * Client-side stock price fetchers.
 * Ported from src/app/api/price/route.ts so static export can drop /api/price.
 */

export interface PriceData {
  symbol: string;
  name?: string;
  price: number;
  change: number;
  changePercent: number;
  prevClose?: number;
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
  timestamp: string;
  source: 'realtime' | 'fund' | 'manual';
  exchange?: string;
  dataTier?: 'realtime' | 'delayed' | 'estimate' | 'confirmed' | 'cached' | 'stale';
  sourceLabel?: string;
}

function toSinaSymbol(symbol: string): { sinaSymbol: string; exchange: string } {
  const upper = symbol.toUpperCase();
  if (/^[023]\d{5}$/.test(upper)) return { sinaSymbol: `sz${upper}`, exchange: 'SZ' };
  if (/^[569]\d{5}$/.test(upper)) return { sinaSymbol: `sh${upper}`, exchange: 'SH' };
  if (/^\d{5}$/.test(upper)) return { sinaSymbol: `hk${upper}`, exchange: 'HK' };
  if (/^[A-Z]{1,5}$/.test(upper)) return { sinaSymbol: `us${upper.toLowerCase()}`, exchange: 'US' };
  return { sinaSymbol: upper, exchange: 'UNKNOWN' };
}

function parseAShareResponse(symbol: string, text: string): PriceData | null {
  try {
    const match = text.match(/="([^"]+)"/);
    if (!match) return null;
    const parts = match[1].split(',');
    if (parts.length < 32) return null;

    const name = parts[0].trim();
    const open = parseFloat(parts[1]) || 0;
    const prevClose = parseFloat(parts[2]) || 0;
    const price = parseFloat(parts[3]) || 0;
    const high = parseFloat(parts[4]) || 0;
    const low = parseFloat(parts[5]) || 0;
    const volume = parseFloat(parts[8]) || 0;
    const timestamp = parts[30] && parts[31] ? `${parts[30]} ${parts[31]}` : new Date().toISOString();

    if ((Number(parts[3]) === 0 || price === prevClose) && parts[3].trim() && prevClose > 0 && open === 0 && volume === 0) {
      return { symbol, name, price: prevClose, prevClose, timestamp, change: 0, changePercent: 0,
        source: 'realtime', dataTier: 'cached', sourceLabel: '暂无成交，使用昨收价' };
    }
    if (price === 0) return null;

    const change = price - prevClose;
    const changePercent = prevClose > 0 ? (change / prevClose) * 100 : 0;

    return { symbol, name, price, change, changePercent, prevClose, open, high, low, volume, timestamp, source: 'realtime' };
  } catch {
    return null;
  }
}

function parseUSStockResponse(symbol: string, text: string): PriceData | null {
  try {
    const match = text.match(/="([^"]+)"/);
    if (!match) return null;
    const parts = match[1].split(',');
    if (parts.length < 10) return null;

    const name = parts[0].trim().replace(/^["']|["']$/g, '');
    const price = parseFloat(parts[1]) || 0;
    const change = parseFloat(parts[2]) || 0;
    const changePercent = parseFloat(parts[3]) || 0;
    const prevClose = parts[4] ? parseFloat(parts[4]) : 0;
    const open = parseFloat(parts[5]) || 0;
    const high = parseFloat(parts[6]) || 0;
    const low = parseFloat(parts[7]) || 0;
    const volume = parseFloat(parts[9]) || 0;

    if (price === 0) return null;

    return { symbol, name, price, change, changePercent, prevClose, open, high, low, volume, timestamp: new Date().toISOString(), source: 'realtime', exchange: 'US' };
  } catch {
    return null;
  }
}

function parseHKResponse(symbol: string, text: string): PriceData | null {
  try {
    const match = text.match(/="([^"]+)"/);
    if (!match) return null;
    const parts = match[1].split(',');
    if (parts.length < 15) return null;

    const name = parts[1]?.trim() || parts[0]?.trim() || '';
    const open = parseFloat(parts[2]) || 0;
    const prevClose = parseFloat(parts[3]) || 0;
    const high = parseFloat(parts[4]) || 0;
    const low = parseFloat(parts[5]) || 0;
    const price = parseFloat(parts[6]) || 0;
    const change = parseFloat(parts[7]) || 0;
    const changePercent = parseFloat(parts[8]) || 0;
    const volume = parseFloat(parts[12]) || 0;
    const date = parts[17]?.replaceAll('/', '-');
    if (!isDay(date) || !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(parts[18])) return null;
    const timestamp = date + ' ' + parts[18];

    if (price === 0) return null;

    return { symbol, name, price, change, changePercent, prevClose, open, high, low, volume, timestamp, source: 'realtime', exchange: 'HK' };
  } catch {
    return null;
  }
}

async function parseUSResponse(symbol: string): Promise<PriceData | null> {
  const yahooSymbol = symbol.toUpperCase();
  const yahooUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${yahooSymbol}?interval=1d&range=1d`;

  try {
    const yahooResponse = await fetch(yahooUrl, { signal: AbortSignal.timeout(5000) });
    if (yahooResponse.ok) {
      const yahooData = await yahooResponse.json();
      const result = yahooData?.chart?.result?.[0];
      if (result) {
        const meta = result.meta;
        const quote = result.indicators?.quote?.[0];
        if (meta && quote && (!meta.symbol || meta.symbol === yahooSymbol)) {
          const price = meta.regularMarketPrice || quote.close?.[0];
          const prevClose = meta.previousClose || quote.close?.[1];
          if (price) {
            const change = price - prevClose;
            const changePercent = prevClose > 0 ? (change / prevClose) * 100 : 0;
            return {
              symbol, name: meta.shortName || meta.symbol, price, change, changePercent, prevClose,
              open: meta.regularMarketOpen || quote.open?.[0],
              high: meta.regularMarketDayHigh || quote.high?.[0],
              low: meta.regularMarketDayLow || quote.low?.[0],
              volume: meta.regularMarketVolume,
              timestamp: meta.regularMarketTime ? new Date(meta.regularMarketTime * 1000).toISOString() : new Date().toISOString(),
              sourceLabel: meta.regularMarketTime ? 'Yahoo Finance' : 'Yahoo Finance · 获取时间',
              source: 'realtime', exchange: 'US'
            };
          }
        }
      }
    }
  } catch {}

  return fetchUSFromSina(symbol);
}

async function fetchUSFromSina(symbol: string): Promise<PriceData | null> {
  const upper = symbol.toUpperCase();
  const sinaSymbol = `gb_${upper.toLowerCase()}`;
  const url = `https://hq.sinajs.cn/list=${sinaSymbol}`;

  try {
    const response = await fetch(url, {
      headers: { Referer: 'https://finance.sina.com.cn', 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(5000)
    });

    if (!response.ok) return null;

    const buffer = await response.arrayBuffer();
    const decoder = new TextDecoder('gbk');
    const text = decoder.decode(buffer);

    return parseUSStockResponse(symbol, text);
  } catch {
    return null;
  }
}

// Batch the HK tickers; a missing row must not fall through to a second
// Eastmoney call when the server is already comparing all three feeds.
export async function fetchSinaHK(symbols: string[]) {
  const quotes = new Map<string, PriceData>();
  const wanted = new Set(symbols);
  try {
    const response = await fetch('https://hq.sinajs.cn/list=' + symbols.map(s => 'hk' + s).join(','), {
      headers: { Referer: 'https://finance.sina.com.cn', 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(2200), cache: 'no-store',
    });
    if (!response.ok) return quotes;
    const text = new TextDecoder('gbk').decode(await response.arrayBuffer());
    for (const [line, code] of text.matchAll(/var hq_str_hk(\d{5})="[^"]*"/g)) {
      if (!wanted.has(code)) continue;
      const quote = parseHKResponse(code, line);
      if (quote) quotes.set(code, { ...quote, sourceLabel: '新浪财经 · 港股' });
    }
  } catch { /* The other providers can still supply a quote. */ }
  return quotes;
}

async function fetchFromSina(symbol: string): Promise<PriceData | null> {
  const { sinaSymbol, exchange } = toSinaSymbol(symbol);
  if (exchange === 'HK') return (await fetchSinaHK([symbol])).get(symbol) ?? fetchFromEastMoney(symbol, exchange);

  try {
    const url = `https://hq.sinajs.cn/list=${sinaSymbol}`;
    const response = await fetch(url, {
      headers: { Referer: 'https://finance.sina.com.cn', 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(2200), cache: 'no-store'
    });

    if (response.ok) {
      const buffer = await response.arrayBuffer();
      const decoder = new TextDecoder('gbk');
      const text = decoder.decode(buffer);

      if (!text.trim().startsWith('var hq_str_' + sinaSymbol + '="')) return null;
      if (exchange === 'SZ' || exchange === 'SH') {
        const result = parseAShareResponse(symbol, text);
        if (result) return {...result,sourceLabel:result.sourceLabel || '新浪财经'};
      }
    }
  } catch {}

  if (/^5\d{5}$/.test(symbol.toUpperCase())) {
    return fetchFundFromEastMoney(symbol);
  }

  if (exchange === 'SZ' || exchange === 'SH') return fetchFromEastMoney(symbol, exchange);
  return null;
}

export async function fetchFromEastMoney(symbol: string, exchange: string): Promise<PriceData | null> {
  const secid = exchange === 'HK' ? `116.${symbol}` : exchange === 'SZ' ? `0.${symbol}` : `1.${symbol}`;
  const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${secid}&fields=f43,f44,f45,f46,f47,f48,f57,f58,f59,f60,f86,f107,f169,f170,f171`;

  try {
    const response = await fetch(url, {
      headers: { Referer: 'https://quote.eastmoney.com', 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(exchange === 'HK' ? 2500 : 3500), cache: 'no-store'
    });

    if (!response.ok) return null;
    const data = await response.json();
    const info = data?.data;
    if (!info || (info.f57 && info.f57 !== symbol)) return null;
    const decimals = info.f59 ?? (exchange === 'HK' ? 3 : 2);
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 5) return null;
    const scale = 10 ** decimals;
    const observed = Number(info.f86) * 1000;
    const dated = observed > Date.UTC(1990,0,1) && observed <= Date.now() + 60000;

    // HK comparison requires the actual exchange, scale and provider time.
    if (exchange === 'HK' && (!dated || info.f57 !== symbol || info.f59 == null ||
        (info.f107 != null && Number(info.f107) !== 116))) return null;
    const price = info.f43 / scale;
    if (!Number.isFinite(price) || price <= 0) return null;
    const prevClose = info.f60 ? info.f60 / scale : 0;
    const change = price - prevClose;
    const changePercent = prevClose > 0 ? (change / prevClose) * 100 : 0;

    return {
      symbol, name: info.f58 || symbol, price, change, changePercent, prevClose,
      open: info.f46 / scale, high: info.f44 / scale, low: info.f45 / scale, volume: exchange === 'HK' ? info.f47 : info.f47 / 100,
      timestamp: new Date(dated ? observed : Date.now()).toISOString(), source: 'realtime', exchange,
      sourceLabel: dated ? '东方财富' : '东方财富 · 获取时间'
    };
  } catch {
    return null;
  }
}

export async function fetchFundFromEastMoney(symbol: string): Promise<PriceData | null> {
  // Determine market: SH funds start with 5, SZ funds start with 1 or 15
  const upper = symbol.toUpperCase();
  const marketId = /^5\d{5}$/.test(upper) ? '1' : '0';
  const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${marketId}.${symbol}&fields=f43,f44,f45,f46,f47,f48,f57,f58,f59,f60,f86`;

  try {
    const response = await fetch(url, {
      headers: { Referer: 'https://quote.eastmoney.com', 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(3500), cache: 'no-store'
    });

    if (!response.ok) return null;
    const data = await response.json();
    const info = data?.data;
    if (!info || !info.f43 || (info.f57 && info.f57 !== symbol)) return null;
    const decimals = info.f59 ?? 3;
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 5) return null;
    const scale = 10 ** decimals;
    const observed = Number(info.f86) * 1000;
    if (observed > Date.now() + 60000) return null;
    const dated = observed > Date.UTC(1990,0,1);

    const price = info.f43 / scale;
    const prevClose = info.f60 ? info.f60 / scale : price;
    const high = info.f44 ? info.f44 / scale : price;
    const low = info.f45 ? info.f45 / scale : price;
    const open = info.f46 ? info.f46 / scale : price;

    if (!Number.isFinite(price) || price <= 0) return null;

    const change = price - prevClose;
    const changePercent = prevClose > 0 ? (change / prevClose) * 100 : 0;

    return {
      symbol,
      name: info.f58 || symbol,
      price,
      change,
      changePercent,
      prevClose,
      open,
      high,
      low,
      volume: info.f47 || 0,
      timestamp: new Date(dated ? observed : Date.now()).toISOString(),
      sourceLabel: dated ? '东方财富场内行情' : '东方财富场内行情 · 获取时间',
      source: 'fund'
    };
  } catch {
    return null;
  }
}

export function getExchange(symbol: string): string {
  const upper = symbol.toUpperCase();
  if (/\.OF$/i.test(upper)) return 'FUND_OF';
  // Exchange-traded funds: 5xxxxx (SH), 15xxxx/16xxxx/18xxxx (SZ).
  if (isListedFund(upper)) return 'FUND';
  // OTC fund codes: 6-digit codes that don't match A-share stock patterns.
  if (/^\d{6}$/.test(upper) && !mainlandStock(upper)) return 'FUND_OTC';
  if (/^[023]\d{5}$/.test(upper)) return 'SZ';
  if (/^[569]\d{5}$/.test(upper)) return 'SH';
  if (/^\d{5}$/.test(upper)) return 'HK';
  if (/^[A-Z]{1,5}$/.test(upper)) return 'US';
  if (/^[A-Z]{6}$/.test(upper)) return 'FOREX';
  return 'UNKNOWN';
}

export async function fetchSymbol(symbol: string): Promise<PriceData | null> {
  const exchange = getExchange(symbol);

  if (exchange === 'FUND_OF') return fetchOFFundNAV(symbol);
  if (exchange === 'FUND') return fetchFundNAV(symbol);
  if (exchange === 'FUND_OTC') return fetchOtcFundDirect(symbol);
  if (exchange === 'SZ' || exchange === 'SH' || exchange === 'HK') return fetchFromSina(symbol);
  if (exchange === 'US') return parseUSResponse(symbol);
  return null;
}

/**
 * Direct browser fetch for OTC fund NAV.
 * Used as a fallback when the server-side /api/fund-price route is unreachable.
 * Unlike fetchSymbol, this always treats the code as a fund regardless of getExchange.
 */
export async function fetchOtcFundDirect(symbol: string): Promise<PriceData | null> {
  const fundCode = symbol.toUpperCase().replace(/\.OF$/, '');

  // Try intraday estimate first
  try {
    const response = await fetch(`https://fundgz.1234567.com.cn/js/${fundCode}.js?rt=${Date.now()}`, {
      headers: { Referer: 'https://fund.eastmoney.com', 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(8000),
    });
    if (response.ok) {
      const match = (await response.text()).match(/jsonpgz\((.+)\)/);
      if (match) {
        const data = JSON.parse(match[1]);
        const price = Number(data.gsz);
        const prevClose = Number(data.dwjz);
        if (Number.isFinite(price) && price > 0 && Number.isFinite(prevClose) && prevClose > 0) {
          const change = price - prevClose;
          return {
            symbol: fundCode,
            name: data.name || fundCode,
            price,
            change,
            changePercent: (change / prevClose) * 100,
            prevClose,
            open: price,
            high: price,
            low: price,
            volume: 0,
            timestamp: data.gztime || data.jzrq,
            source: 'fund',
            dataTier: 'estimate',
            sourceLabel: '天天基金盘中估值',
          };
        }
      }
    }
  } catch {
    // Continue to confirmed NAV
  }

  // Try confirmed NAV (lsjz endpoint)
  try {
    const response = await fetch(
      `https://api.fund.eastmoney.com/f10/lsjz?fundCode=${fundCode}&pageIndex=1&pageSize=2`,
      {
        headers: { Referer: 'https://fundf10.eastmoney.com/', 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (response.ok) {
      const body = await response.json();
      const rows = body?.Data?.LSJZList;
      const latest = rows?.[0];
      const price = Number(latest?.DWJZ);
      if (latest && Number.isFinite(price) && price > 0) {
        const previous = Number(rows?.[1]?.DWJZ);
        const reportedPercent = Number(latest.JZZZL);
        const prevClose = Number.isFinite(previous) && previous > 0
          ? previous
          : Number.isFinite(reportedPercent) && reportedPercent !== -100
            ? price / (1 + reportedPercent / 100)
            : price;
        const change = price - prevClose;
        return {
          symbol: fundCode,
          name: fundCode,
          price,
          change,
          changePercent: prevClose > 0 ? (change / prevClose) * 100 : 0,
          prevClose,
          open: price,
          high: price,
          low: price,
          volume: 0,
          timestamp: `${latest.FSRQ}T15:00:00+08:00`,
          source: 'fund',
          dataTier: 'confirmed',
          sourceLabel: '东方财富历史净值',
        };
      }
    }
  } catch {
    // Continue to pingzhongdata
  }

  // Try pingzhongdata (fund page data)
  try {
    const response = await fetch(`https://fund.eastmoney.com/pingzhongdata/${fundCode}.js?v=${Date.now()}`, {
      headers: { Referer: `https://fund.eastmoney.com/${fundCode}.html`, 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(8000),
    });
    if (response.ok) {
      const text = await response.text();
      const name = text.match(/var\s+fS_name\s*=\s*"([^"]+)"/)?.[1] || fundCode;
      const trendRaw = text.match(/var\s+Data_netWorthTrend\s*=\s*(\[[\s\S]*?\]);/)?.[1];
      if (trendRaw) {
        const trend = JSON.parse(trendRaw) as { x: number; y: number; equityReturn?: number }[];
        const latest = trend.at(-1);
        const previous = trend.at(-2);
        const price = Number(latest?.y);
        const previousPrice = Number(previous?.y);
        if (latest && Number.isFinite(price) && price > 0) {
          const reportedPercent = Number(latest.equityReturn);
          const prevClose = Number.isFinite(previousPrice) && previousPrice > 0
            ? previousPrice
            : Number.isFinite(reportedPercent) && reportedPercent !== -100
              ? price / (1 + reportedPercent / 100)
              : price;
          const change = price - prevClose;
          return {
            symbol: fundCode,
            name,
            price,
            change,
            changePercent: prevClose > 0 ? (change / prevClose) * 100 : 0,
            prevClose,
            open: price,
            high: price,
            low: price,
            volume: 0,
            timestamp: new Date(latest.x).toISOString(),
            source: 'fund',
            dataTier: 'confirmed',
            sourceLabel: '东方财富基金页数据',
          };
        }
      }
    }
  } catch {
    // All direct sources exhausted
  }

  return null;
}

async function fetchOFFundNAV(symbol: string): Promise<PriceData | null> {
  try {
    const response = await fetch(`/api/fund-price?symbols=${encodeURIComponent(symbol)}`, {
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      return fetchFundFromEastMoney(symbol);
    }

    const data = await response.json();
    if (data.prices && data.prices.length > 0) {
      return data.prices[0];
    }
  } catch {}

  return fetchFundFromEastMoney(symbol);
}

async function fetchFundNAV(symbol: string): Promise<PriceData | null> {
  try {
    const response = await fetch(`/api/fund-price?symbols=${encodeURIComponent(symbol)}`, {
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      return fetchFundFromEastMoney(symbol);
    }

    const data = await response.json();
    if (data.prices && data.prices.length > 0) {
      return data.prices[0];
    }
  } catch {}

  return fetchFundFromEastMoney(symbol);
}
