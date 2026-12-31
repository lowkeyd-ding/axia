import type { Account, Position } from '@/types';
import type { FxRates } from './fx';
import type { ledgerInputs } from './ledgerInputs';
import { ledgerDate, shiftDate } from './businessDate';
import { isDay, periodEnds } from './marketHistory';
import { createPeriodEvaluator } from './periodPnL';

export type ReturnObservation = {
  date: string;
  remaining: number;
  yearOnly?: boolean;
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
  const yearEnd = periodEnds(today)[2];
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
  if (!dates.size && !positions.length && !events.length) return [];
  // Include the actual window cutoffs even if they fall on a non-trading day.
  for (const days of [7, 30, 90, 365]) {
    const boundary = shiftDate(today, -days);
    if ((opening && opening<=boundary) || [...dates].some(day => day <= boundary)) include(boundary);
  }

  // Always evaluate the same cutoff as the annual card, including leap years
  // and positions first recorded during the year. Keep other windows independent.
  const yearOnly = !dates.has(yearEnd);
  dates.add(yearEnd);
  const evaluate = createPeriodEvaluator(positions, accounts, rates, prices, trades, ctx, false, today);
  const observations: ReturnObservation[] = [];
  for (const date of [...dates].sort()) {
    const keys: string[] = [];
    const result = evaluate(date, keys);
    if (Number.isFinite(result.change)) observations.push({
      date, remaining: result.change, scope: JSON.stringify(keys.sort()), excluded: result.excluded ?? [],
      ...(yearOnly && date===yearEnd ? {yearOnly:true} : {}),
    });
  }
  return observations;
}

export type TrendRange = number | 'ytd';

export function netReturnSeries(observations: ReturnObservation[], today: string, days: TrendRange) {
  const since = days==='ytd' ? periodEnds(today)[2] : shiftDate(today,-days);
  const window = observations.filter(row => (!days || row.date>=since) &&
    (!row.yearOnly || days==='ytd' || row.date===since));
  const first = window[0];
  if (!first || (days==='ytd' && first.date!==since)) return {points:[],excluded:[],omitted:0};
  // Fix coverage at the opening observation. A denser group later in the year
  // may be missing a large holding and cannot replace the original baseline.
  const rows = window.filter(row => row.scope===first.scope);
  const points = rows.map(row => ({
    date: row.date, value: Math.round((first.remaining - row.remaining) * 100) / 100,
  }));
  points.push({date:today, value:first.remaining});
  return {points, excluded:first.excluded, omitted:window.length-rows.length};
}
