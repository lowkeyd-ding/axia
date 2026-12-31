// Account types
export interface Account {
  id: string;
  name: string;
  type: 'bank' | 'securities' | 'fund' | 'other';
  institution?: string;
  holder?: string;
  balance: number;
  currency: string;
  createdAt: string;
  updatedAt: string;
}

export const ACCOUNT_TYPE_LABELS: Record<Account['type'], string> = {
  bank: '银行',
  securities: '证券',
  fund: '基金',
  other: '其他',
};

// Asset types
export type AssetType = 'stock' | 'fund' | 'bank_wealth_management' | 'bank_cash';

// Position types
export interface PriceSnapshot {
  id: string;
  symbol: string;
  assetType: 'stock' | 'fund';
  date: string;
  price: number;
  currency: string;
  source: string;
  dataTier?: 'realtime' | 'delayed' | 'estimate' | 'confirmed' | 'cached' | 'stale';
  createdAt: string;
}

// Position types
export interface Position {
  openingFx?:number;
  quote?: {source:string; timestamp:string; tier:string};
  id: string;
  accountId: string;
  assetType: AssetType;
  symbol: string;
  name: string;
  quantity: number;
  avgCost: number;
  currentPrice: number;
  currency?: string; // 持仓币种，如果不填则使用账户币种
  buyDate?: string; // 买入日期 YYYY-MM-DD
  /**
   * @deprecated 以下基准字段由旧收益引擎使用，新域层通过事件投影和价格观测推导收益。
   * 后续迁移完成后将移除这些字段，不要在新代码中依赖它们。
   */
  dailyBasePrice?: number;     // 今日基准价，写入后当日不再变化
  monthlyBasePrice?: number;   // 本月基准价，写入后当月不再变化
  yearlyBasePrice?: number;    // 本年基准价，写入后本年不再变化
  dailyBaseDate?: string;      // 今日基准日期 YYYY-MM-DD（等于当天日期才有效）
  monthlyBaseMonth?: string;   // 本月基准月份 YYYY-MM
  yearlyBaseYear?: string;     // 本年基准年份 YYYY
  createdAt: string;
  updatedAt: string;
}

// Asset type configuration
export const ASSET_TYPE_CONFIG: Record<AssetType, { label: string; icon: import('@/components/Icon').IconName; color: string }> = {
  stock: { label: '股票', icon: 'chart', color: 'text-blue-600 bg-blue-100 border-blue-200' },
  fund: { label: '基金', icon: 'fund', color: 'text-indigo-700 bg-indigo-50 border-indigo-100' },
  bank_wealth_management: { label: '银行理财', icon: 'bank', color: 'text-zinc-700 bg-zinc-50 border-zinc-200' },
  bank_cash: { label: '现金', icon: 'wallet', color: 'text-blue-800 bg-blue-50 border-blue-200' },
};

export const ASSET_TYPES = Object.keys(ASSET_TYPE_CONFIG) as AssetType[];

export function isBankProduct(type: AssetType) {
  return type === 'bank_wealth_management' || type === 'bank_cash';
}

// Snapshot types
export interface Snapshot {
  /** Exact cutoff for intraday records. Date-only legacy records denote end of day. */
  asOf?: string;
  fxToCny?: Record<string, number>;
  fxSource?: Record<string, string>;
  exposure?: Record<string, number>;
  id: string;
  date: string;
  totalValue: number;
  cash: number;
  investments: number;
  dailyChange: number;
  dailyChangePercent: number;
  totalChange: number; // Change from first snapshot
  totalChangePercent: number;
  allocations: AssetAllocation[];
  accountValues: AccountValue[];
  positionValues: PositionValue[]; // Detailed position values
  note?: string;
  dataQuality?: { complete: boolean; issues: string[] };
  createdAt: string;
}

export interface AssetAllocation {
  type: AssetType;
  value: number;
  percentage: number;
}

export interface AccountValue {
  accountId: string;
  accountName: string;
  currency: string;
  value: number;
  cash: number;
  investments: number;
}

export interface PositionValue {
  positionId: string;
  symbol: string;
  name: string;
  assetType: AssetType;
  quantity: number;
  avgCost: number;
  currentPrice: number;
  value: number;
  pnl: number;
  pnlPercent: number;
}

// Lot types — individual buy lots for P&L tracking per buy point
export interface Lot {
  unitCost?: number;
  opening?: boolean;
  fxToCny?: number;
  id: string;
  positionId: string;
  quantity: number;         // 原买入数量
  remainingQuantity: number; // 剩余未卖出数量
  price: number;            // 买入价格
  fees: number;             // 买入手续费
  executedAt: string;       // 买入时间
  createdAt: string;
  sourceTradeId?: string;   // 创建该批次的交易，用于安全回滚
  deletedAt?: string;       // 清仓后软删除
}

// Trade types
export interface Trade {
  inKind?: boolean;
  /** Broker RMB consideration before RMB fees. Original total stays in HKD. */
  settlementCny?: number;
  fxToCny?: number;
  id: string;
  accountId: string;
  positionId?: string; // Optional link to position for updates
  assetType: AssetType;
  symbol: string;
  name: string;
  type: 'buy' | 'sell';
  quantity: number;
  price: number;
  total: number;
  fees: number;
  executedAt: string;
  createdAt: string;
}

// Transfer types (资金转入转出)
export interface Transfer {
  inKind?: boolean;
  fxToCny?: number;
  fxSource?: string;
  id: string;
  fromAccountId: string;
  toAccountId: string;
  amount: number;
  currency: string;
  note?: string;
  createdAt: string;
}

export type CashAdjustmentCategory = 'dividend' | 'interest' | 'tax' | 'fee';

export interface CashAdjustment {
  fxToCny?: number;
  id: string;
  accountId: string;
  category: CashAdjustmentCategory;
  amount: number;
  currency: string;
  symbol?: string;
  note?: string;
  occurredAt: string;
  createdAt: string;
}

// Trade execution result
export interface TradeExecutionResult {
  success: boolean;
  trade?: Trade;
  position?: Position;
  accountBalance?: number;
  error?: string;
}

// Target allocation types
export interface TargetAllocation {
  id: string;
  name: string;
  description?: string;
  allocations: AllocationTarget[];
  createdAt: string;
  updatedAt: string;
}

export interface AllocationTarget {
  category: string;
  percentage: number;
}

// Action result types
export interface ActionResult<T> {
  success: boolean;
  data?: T;
  error?: string;
}
