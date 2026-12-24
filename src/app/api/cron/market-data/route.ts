import { NextRequest, NextResponse } from 'next/server';
import { refreshPricesByType } from '@/lib/priceApi';
import { getHkexSettlementRate } from '@/lib/hkexRateClient';
import { inferCurrencyFromSymbol } from '@/lib/fx';
import { query, withTransaction } from '@/lib/server/db';
import type { Position } from '@/types';

export const dynamic = 'force-dynamic';

function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
}

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const positions = await query<{ payload: Position }>(
    `SELECT payload FROM portfolio_records WHERE entity_type = 'positions' AND deleted_at IS NULL`,
  );

  const symbols = new Map<string, { symbol: string; assetType: 'stock' | 'fund'; currency: string }>();
  for (const { payload: position } of positions.rows) {
    if (position.assetType !== 'stock' && position.assetType !== 'fund') continue;
    const symbol = String(position.symbol).toUpperCase();
    symbols.set(`${position.assetType}:${symbol}`, {
      symbol,
      assetType: position.assetType,
      currency: position.currency || inferCurrencyFromSymbol(symbol),
    });
  }

  const items = [...symbols.values()];
  const prices = await refreshPricesByType(items.map((item) => item.symbol), items.map((item) => item.assetType));
  const date = today();
  const snapshots = (prices.prices || []).map((price) => {
    const item = items.find((candidate) => candidate.symbol === price.symbol.toUpperCase());
    return {
      symbol: price.symbol.toUpperCase(),
      asset_type: item?.assetType || 'stock',
      date,
      price: price.price,
      currency: item?.currency || inferCurrencyFromSymbol(price.symbol),
      source: price.source,
      data_tier: price.dataTier || null,
    };
  });

  const hkex = await getHkexSettlementRate();
  await withTransaction(async (client) => {
    for (const snapshot of snapshots) {
      await client.query(
        `INSERT INTO market_price_snapshots (symbol, asset_type, date, price, currency, source, data_tier)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (symbol, date) DO UPDATE SET price=EXCLUDED.price, currency=EXCLUDED.currency, source=EXCLUDED.source, data_tier=EXCLUDED.data_tier`,
        [snapshot.symbol, snapshot.asset_type, snapshot.date, snapshot.price, snapshot.currency, snapshot.source, snapshot.data_tier],
      );
    }
    if (hkex.rate?.date) {
      await client.query(
        `INSERT INTO hkex_rates (date, bid, ask) VALUES ($1,$2,$3)
         ON CONFLICT (date) DO UPDATE SET bid=EXCLUDED.bid, ask=EXCLUDED.ask`,
        [hkex.rate.date, hkex.rate.bid, hkex.rate.ask],
      );
    }
  });

  return NextResponse.json({ ok: true, date, trackedSymbols: items.length, savedSnapshots: snapshots.length, hkexSource: hkex.source, hkexDate: hkex.rate?.date ?? null });
}
