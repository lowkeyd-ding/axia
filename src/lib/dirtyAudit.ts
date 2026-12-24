import type { Position, Trade } from '@/types';

export interface DirtyHoldingItem {
  positionId: string;
  symbol: string;
  reason: string;
  severity: 'low' | 'medium' | 'high';
}

export interface DirtyTradeItem {
  id: string;
  reason: string;
  severity: 'low' | 'medium' | 'high';
}

export interface DirtyAuditReport {
  dirtyHoldings: DirtyHoldingItem[];
  dirtyTrades: DirtyTradeItem[];
}

function isFuture(date: string): boolean {
  return date > new Date().toISOString().slice(0, 10);
}

export function auditDirtyHoldings(positions: Position[]): DirtyHoldingItem[] {
  return positions.flatMap((position) => {
    const issues: DirtyHoldingItem[] = [];
    if (!position.buyDate) {
      issues.push({ positionId: position.id, symbol: position.symbol, reason: '缺少买入日期，无法重建历史持仓', severity: 'medium' });
    } else if (isFuture(position.buyDate.slice(0, 10))) {
      issues.push({ positionId: position.id, symbol: position.symbol, reason: '买入日期晚于当前日期', severity: 'high' });
    }
    if (position.quantity <= 0) {
      issues.push({ positionId: position.id, symbol: position.symbol, reason: '持仓数量非正数', severity: 'high' });
    }
    if (position.avgCost <= 0 || position.currentPrice <= 0) {
      issues.push({ positionId: position.id, symbol: position.symbol, reason: '成本价或当前价无效', severity: 'high' });
    }
    if (position.monthlyBasePrice !== undefined && position.monthlyBasePrice <= 0) {
      issues.push({ positionId: position.id, symbol: position.symbol, reason: '月度基准价无效', severity: 'medium' });
    }
    if (position.yearlyBasePrice !== undefined && position.yearlyBasePrice <= 0) {
      issues.push({ positionId: position.id, symbol: position.symbol, reason: '年度基准价无效', severity: 'medium' });
    }
    return issues;
  });
}

export function auditDirtyTrades(trades: Trade[]): DirtyTradeItem[] {
  return trades.flatMap((trade) => {
    const issues: DirtyTradeItem[] = [];
    if (trade.quantity <= 0) {
      issues.push({ id: trade.id, reason: '交易数量非正数', severity: 'high' });
    }
    if (trade.price <= 0 || trade.total <= 0) {
      issues.push({ id: trade.id, reason: '交易价格或总额无效', severity: 'high' });
    }
    if (trade.fees < 0) {
      issues.push({ id: trade.id, reason: '手续费为负数', severity: 'medium' });
    }
    if (!trade.executedAt) {
      issues.push({ id: trade.id, reason: '缺少执行时间', severity: 'high' });
    }
    return issues;
  });
}

export function buildDirtyAuditReport(input: { positions: Position[]; trades: Trade[] }): DirtyAuditReport {
  return {
    dirtyHoldings: auditDirtyHoldings(input.positions),
    dirtyTrades: auditDirtyTrades(input.trades),
  };
}
