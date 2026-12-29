import type { Account, Position } from '@/types';
import type { FxRates } from './fx';
import type { ledgerInputs } from './ledgerInputs';
import { ledgerDate, shiftDate } from './businessDate';
import { isDay } from './marketHistory';
import { createPeriodEvaluator } from './periodPnL';

export type ReturnObservation = {
  date: string;
  remaining: number;
  scope: string;
  excluded: string[];
};

// Each observation measures net P&L from that day's cutoff to the same current
// ledger. Rebase by subtraction, never by adding overlapping period returns.
export function returnObservations(
  positions: Position[], accounts: Account[], rates: FxRates,
  ctx: ReturnType<typeof ledgerInputs>, today: string,
): ReturnObservation[] {
  const { trades, prices, snapshots, cashAdjustments, history } = ctx;
  const yearStart = shiftDate(today, -365);
  const events = [
    ...positions.map(p => p.buyDate),
    ...trades.map(t => t.executedAt),
    ...cashAdjustments.map(a => a.occurredAt),
  ].filter((date): date is string => Boolean(date)).map(ledgerDate).filter(isDay).sort();
  const opening = events.length ? shiftDate(events[0], -1) : undefined;
  const start = opening && opening > yearStart ? opening : yearStart;
  const dates = new Set<string>();
  function include(day: string) {
    if (day >= start && day < today && isDay(day)) dates.add(day);
  }
  for (const price of prices) {
    if (price.source !== 'rebuild' && (!price.dataTier || price.dataTier === 'confirmed')) include(price.date);
  }
  for (const series of Object.values(history)) {
    if (series.kind === 'fx') for (const point of series.points) include(point.date);
  }
  for (const record of snapshots) {
    if (record.dataQuality?.complete !== false && isDay(record.date) && record.date < today) dates.add(record.date);
  }
  for (const event of events) {
    // A manual holding may predate the first priced asset. Include the day
    // before each new event so its initial purchase cost can be subtracted.
    if (event <= today) {
      include(shiftDate(event, -1));
      include(event);
    }
  }
  if (!dates.size) return [];
  // Include the actual window cutoffs even if they fall on a non-trading day.
  for (const days of [7, 30, 90, 365]) {
    const boundary = shiftDate(today, -days);
    if ([...dates].some(day => day <= boundary)) include(boundary);
  }

  const evaluate = createPeriodEvaluator(positions, accounts, rates, prices, trades, ctx, false, today);
  const observations: ReturnObservation[] = [];
  for (const date of [...dates].sort()) {
    const keys: string[] = [];
    const result = evaluate(date, keys);
    if (Number.isFinite(result.change)) observations.push({
      date, remaining: result.change, scope: JSON.stringify(keys), excluded: result.excluded ?? [],
    });
  }
  return observations;
}

export function netReturnSeries(observations: ReturnObservation[], today: string, days: number) {
  const since = shiftDate(today, -days);
  // Never mix different sets of assets on one curve. A temporarily missing
  // quote should not appear as a loss or a gain. Prefer the densest comparable
  // history, then the most complete set when there is a tie.
  const groups = new Map<string, ReturnObservation[]>();
  for (const row of observations) {
    if (days && row.date < since) continue;
    if (!groups.has(row.scope)) groups.set(row.scope, []);
    groups.get(row.scope)!.push(row);
  }
  const rows = [...groups.values()].sort((a,b) =>
    b.length - a.length || a[0].excluded.length - b[0].excluded.length)[0] ?? [];
  if (!rows.length) return {points: [], excluded: [], omitted: 0};
  const first = rows[0];
  const points = rows.map(row => ({
    date: row.date, value: Math.round((first.remaining - row.remaining) * 100) / 100,
  }));
  points.push({date:today, value:first.remaining});
  return {
    points, excluded:first.excluded,
    omitted:[...groups.values()].reduce((sum, group) => sum + group.length, 0) - rows.length,
  };
}
