export function stockCode(raw: string) {
  const code = raw.trim().toUpperCase();
  const hk = code.match(/^(?:HK)?(\d{1,5})(?:\.HK)?$/);
  if (hk) return hk[1].padStart(5, '0');
  return code.replace(/^(?:SH|SZ)(?=\d{6}$)/, '').replace(/^(\d{6})\.(SH|SZ)$/, '$1');
}

export function mainlandStock(code: string) {
  return /^(?:00[0-3]\d{3}|30[01]\d{3}|6[0-5]\d{4}|68[89]\d{3})$/.test(code);
}

// Listed funds, including SZ 18xxxx REITs. OTC codes must use the NAV feed.
export function isListedFund(code: string) {
  return /^(?:5\d{5}|1[568]\d{4})$/.test(code);
}
