export { getBusinessDateParts, getBusinessDate, getBusinessMonth, getBusinessYear, isSameBusinessDay } from '@/lib/domain/businessDate';

export function formatBusinessDateTime(date: Date | string, locale = 'zh-CN'): string {
  const value = typeof date === 'string' ? new Date(date) : date;
  return new Intl.DateTimeFormat(locale, {
    timeZone: 'Asia/Shanghai',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(value);
}

// datetime-local inputs use wall time. Convert to UTC only on save.
export function localDateTimeInput(value = new Date()) {
  return new Date(value.getTime() - value.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

import { getBusinessDate as shanghai } from './domain/businessDate';

export function ledgerDate(value: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? shanghai(date) : '';
}

export function shiftDate(day: string, delta: number) {
  return new Date(Date.parse(day) + delta * 86400000).toISOString().slice(0, 10);
}
