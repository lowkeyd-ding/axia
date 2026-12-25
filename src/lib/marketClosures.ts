import { shiftDate } from './businessDate';
import { isListedFund, mainlandStock } from './stockCode';

// Full-day closures only. Half-day sessions still produce valid trading dates.
// HKEX circulars CT/075/25 and CT/077/26. SSE notices 10802507 and 10841920.
// Refresh these lists with the annual exchange calendars. For unknown years
// only weekends are certain. A delayed feed alone never implies a holiday.
const holidays = {
  HK: new Set([
    ...'0101 0217 0218 0219 0403 0406 0407 0501 0525 0619 0701 1001 1019 1225'.split(' ').map(d => '2026' + d),
    ...'0101 0208 0209 0326 0329 0405 0513 0609 0701 0916 1001 1008 1227'.split(' ').map(d => '2027' + d),
  ]),
  CN: new Set([
    ...'0101 0102 0216 0217 0218 0219 0220 0223 0406 0501 0504 0505 0619 0925 1001 1002 1005 1006 1007'.split(' ').map(d => '2026' + d),
    ...'0101 0205 0208 0209 0210 0211 0212 0405 0503 0504 0505 0609 0915 1001 1004 1005 1006 1007'.split(' ').map(d => '2027' + d),
  ]),
};

// Return the last scheduled trading day only when the exchange is closed today.
export function lastSessionOnClosure(code: string, kind: string, today: string) {
  const days = kind === 'stock' && /^\d{5}$/.test(code) ? holidays.HK :
    isListedFund(code) || (kind === 'stock' && mainlandStock(code)) ? holidays.CN : null;
  if (!days) return;
  const closed = (day: string) => [0, 6].includes(new Date(day).getUTCDay()) || days.has(day.replaceAll('-', ''));
  if (!closed(today)) return;
  let previous = shiftDate(today, -1);
  while (closed(previous)) previous = shiftDate(previous, -1);
  return previous;
}
