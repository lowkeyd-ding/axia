// A 股习惯，红涨绿跌。
export function getPnLColor(value: number) {
  return value > 0 ? 'text-red-500' : value < 0 ? 'text-green-600' : 'text-zinc-400';
}
