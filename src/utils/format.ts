/**
 * 共享格式化工具函数
 */

export function formatCurrency(
  value: number,
  currency = 'CNY',
  options: { showSign?: boolean } = {}
): string {
  if (!Number.isFinite(value)) return '—';
  const { showSign = false } = options;

  const formatted = new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);

  if (showSign && value !== 0) {
    return value >= 0 ? `+${formatted}` : formatted;
  }

  return formatted;
}

export function formatNativeAmount(value: number, currency: string): string {
  if (!Number.isFinite(value)) return '—';
  const code = currency || 'CNY';
  const label = code === 'CNY' ? '¥' : code === 'HKD' ? 'HKD' : code === 'USD' ? '$' : code;
  return `${label} ${formatNumber(value)}`;
}

export function formatDualCurrency(
  value: number,
  currency: string,
  cnyValue?: number
): string {
  if (!currency || cnyValue == null) return formatNativeAmount(value, currency);
  if (currency === 'CNY') return formatCurrency(cnyValue, 'CNY');
  return `${formatNativeAmount(value, currency)} / 折算人民币 ${formatCurrency(cnyValue, 'CNY')}`;
}

export function formatPercent(value: number, showSign = true): string {
  if (!Number.isFinite(value)) return '—';
  if (Math.abs(value) < 0.005) value = 0;
  const sign = value >= 0 ? '+' : '';
  return showSign ? `${sign}${value.toFixed(2)}%` : `${value.toFixed(2)}%`;
}

export function formatNumber(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('zh-CN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}
