import {maxRows,validateImport,type Draft,type Opening} from './positionImport';
import {rateOf,validRate,type FxRates} from './fx';
import { purchaseCost,lotCostPrice } from './tradeFees';
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { v4 as uuidv4 } from 'uuid';
import {
  Account,
  Position,
  Snapshot,
  Trade,
  Transfer,
  TargetAllocation,
  PriceSnapshot,
  ActionResult,
  TradeExecutionResult,
  Lot,
  CashAdjustment,
} from '@/types';
import { advanceSyncMeta, syncToCloud as cloudSyncToCloud, loadFromCloud as cloudLoadFromCloud, type CloudSyncMeta } from './sync';
import { getBusinessDate } from './businessDate';
import { createCashEvent, type EconomicEvent } from '@/lib/domain/events';
import { createMoney } from '@/lib/domain/money';
import { createQuantity } from '@/lib/domain/quantity';
import { serializeStoreState } from '@/lib/storeSerialization';
import { validateCloudSyncData } from '@/lib/dataValidation';
import { normalizeCurrency } from '@/lib/domain/currency';

// Debounce timer for syncing - 移入 store 内部以便更好地管理
let syncTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 清理同步定时器
 * 在组件卸载或页面切换时调用，防止内存泄漏
 */
export function clearSyncTimer() {
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
}

// Select the storage namespace before reading any persisted portfolio.
let cloudUserId: string | undefined;
export async function openLedger(localOnly: boolean, userId?: string) {
  clearSyncTimer();
  if (!localOnly && !userId) throw new Error('缺少登录信息');
  cloudUserId = localOnly ? undefined : userId;
  useAppStore.persist.setOptions({ name: localOnly ? 'axia-local-v1' : 'axia-user-' + userId });
  await useAppStore.persist.rehydrate();
  if (!useAppStore.persist.hasHydrated()) throw new Error('无法读取浏览器中的账本。请检查网站存储权限，保留现有数据后重试。');
}

// Round to 4 decimal places for quantity and price
function roundQuantity(value: number): number {
  return Math.round(value * 10000) / 10000;
}

// Round to 4 decimal places for price (especially for funds)
function roundPrice(value: number): number {
  return Math.round(value * 10000) / 10000;
}

// Repair only verifiable pre-fee averages. Keep manual overrides and incomplete ledgers intact.
export function restoreRecordedCosts(positions: Position[], lots: Lot[], trades: Trade[]) {
  const orders = new Map(trades.map(t => [t.id, t]));
  return positions.map(p => {
    const remaining = lots.filter(l => l.positionId === p.id && !l.deletedAt && l.remainingQuantity > 0);
    if (p.quantity <= 0 || !remaining.some(l => l.unitCost == null && l.sourceTradeId && l.fees > 0)) return p;
    let quantity = 0, raw = 0, cost = 0;
    for (const lot of remaining) {
      const order = lot.sourceTradeId ? orders.get(lot.sourceTradeId) : undefined;
      if (lot.sourceTradeId && (!order || order.type !== 'buy' || order.symbol !== p.symbol ||
          order.accountId !== p.accountId || order.quantity !== lot.quantity ||
          roundPrice(order.price) !== lot.price || roundCurrency(order.fees) !== lot.fees)) return p;
      quantity += lot.remainingQuantity;
      raw += lot.remainingQuantity * lot.price;
      cost += lot.remainingQuantity * lotCostPrice(lot, trades);
    }
    if (Math.abs(quantity - p.quantity) > 1e-6 || roundPrice(raw / quantity) !== p.avgCost ||
        !Number.isFinite(cost) || cost <= raw) return p;
    return { ...p, avgCost: roundPrice(cost / quantity) };
  });
}

// Round to 2 decimal places for currency
function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100;
}

// Keep the legacy fields compatible with existing exports and data audits.
function legacyBaselines(price: number, day = getBusinessDate()) {
  return {
    dailyBasePrice: price, monthlyBasePrice: price, yearlyBasePrice: price,
    dailyBaseDate: day, monthlyBaseMonth: day.slice(0, 7), yearlyBaseYear: day.slice(0, 4),
  };
}

function updateLegacyBaselines(position: Position, price: number | undefined, reset: boolean) {
  const today = getBusinessDate();
  const current = legacyBaselines(price ?? roundPrice(position.currentPrice), today);
  const changes: Partial<Position> = reset ? { ...current } : {};
  const previous = roundPrice(position.currentPrice);
  for (const [amount, period] of [
    ['dailyBasePrice', 'dailyBaseDate'],
    ['monthlyBasePrice', 'monthlyBaseMonth'],
    ['yearlyBasePrice', 'yearlyBaseYear'],
  ] as const) {
    // Old records lacking a daily basis used the price before the first refresh.
    if (!position.dailyBasePrice && position[amount] === undefined) {
      changes[amount] = previous;
      changes[period] = current[period];
    } else if (price !== undefined && position[period] !== current[period]) {
      changes[amount] = price;
      changes[period] = current[period];
    }
  }
  return changes;
}

// 延迟同步到云端（防抖）
function scheduleCloudSync() {
  if (!cloudUserId) return;
  const state = useAppStore.getState();
  if (state._syncStatus === 'conflict') return;
  clearSyncTimer();
  useAppStore.setState({ _hasUnsyncedChanges: true, _syncStatus: 'dirty' });
  syncTimer = setTimeout(() => void useAppStore.getState().forceSyncNow(), 1000);
}

interface AppState {
  // State
  accounts: Account[];
  positions: Position[];
  snapshots: Snapshot[];
  trades: Trade[];
  transfers: Transfer[];
  targetAllocations: TargetAllocation[];
  lots: Lot[];
  priceSnapshots: PriceSnapshot[];
  economicEvents: EconomicEvent[];
  cashAdjustments: CashAdjustment[];

  // Sync state
  _hasLoadedFromCloud: boolean;
  _lastSyncedAt: string | null;
  _lastCloudUpdatedAt: string | null;
  _hasUnsyncedChanges: boolean;
  _syncStatus: 'local' | 'syncing' | 'synced' | 'dirty' | 'error' | 'conflict';
  _syncError: string | null;
  _pendingCloudData: import('./sync').CloudSyncData | null;
  _pendingCloudUpdatedAt: string | null;
  _pendingCloudMeta: CloudSyncMeta | null;
  _cloudMeta: CloudSyncMeta | null;
  resolveSyncConflict: (choice: 'cloud' | 'local') => Promise<boolean>;

  // Account actions
  addAccount: (account: Omit<Account, 'id' | 'createdAt' | 'updatedAt'>) => ActionResult<Account>;
  updateAccount: (id: string, updates: Partial<Omit<Account, 'id' | 'createdAt'>>) => ActionResult<Account>;
  deleteAccount: (id: string) => ActionResult<string>;

  // Position actions
  importPositions: (accountId:string,rows:Draft[],rates:FxRates)=>ActionResult<Position[]>;
  addPosition: (position: Omit<Position, 'id' | 'createdAt' | 'updatedAt'>) => ActionResult<Position>;
  updatePosition: (id: string, updates: Partial<Omit<Position, 'id' | 'createdAt'>>) => ActionResult<Position>;
  deletePosition: (id: string) => ActionResult<string>;

  // Snapshot actions
  addSnapshot: (snapshot: Omit<Snapshot, 'id' | 'createdAt'>) => ActionResult<Snapshot>;
  updateSnapshot: (id: string, updates: Partial<Omit<Snapshot, 'id' | 'createdAt'>>) => ActionResult<Snapshot>;
  deleteSnapshot: (id: string) => ActionResult<string>;

  // Trade actions
  addTrade: (trade: Omit<Trade, 'id' | 'createdAt'>) => ActionResult<Trade>;
  updateTrade: (id: string, updates: Partial<Omit<Trade, 'id' | 'createdAt'>>) => ActionResult<Trade>;
  deleteTrade: (id: string) => ActionResult<string>;
  executeTrade: (trade: Omit<Trade, 'id' | 'createdAt'>) => TradeExecutionResult;

  // Transfer actions (资金转入转出)
  addTransfer: (transfer: Omit<Transfer, 'id' | 'createdAt'>) => ActionResult<Transfer>;
  deleteTransfer: (id: string) => ActionResult<string>;
  addCashAdjustment: (adjustment: Omit<CashAdjustment, 'id' | 'createdAt'>) => ActionResult<CashAdjustment>;
  deleteCashAdjustment: (id: string) => ActionResult<string>;

  // Target allocation actions
  addTargetAllocation: (allocation: Omit<TargetAllocation, 'id' | 'createdAt' | 'updatedAt'>) => ActionResult<TargetAllocation>;
  updateTargetAllocation: (id: string, updates: Partial<Omit<TargetAllocation, 'id' | 'createdAt'>>) => ActionResult<TargetAllocation>;
  deleteTargetAllocation: (id: string) => ActionResult<string>;

  // Lot actions (per-buy-point P&L tracking)
  addLot: (lot: Omit<Lot, 'id' | 'createdAt'>) => Lot;
  addPriceSnapshot: (snapshot: Omit<PriceSnapshot, 'id' | 'createdAt'>) => PriceSnapshot;

  // Bulk operations
  setAccounts: (accounts: Account[]) => void;
  setPositions: (positions: Position[]) => void;
  setSnapshots: (snapshots: Snapshot[]) => void;
  setTrades: (trades: Trade[]) => void;
  setTransfers: (transfers: Transfer[]) => void;
  setTargetAllocations: (allocations: TargetAllocation[]) => void;

  // Clear all data (used on sign-out)
  resetAll: () => void;

  // Data export/import
  exportData: () => string;
  importData: (jsonString: string) => { success: boolean; message: string };

  // Cloud sync
  syncToCloud: () => Promise<boolean>;
  forceSyncNow: () => Promise<boolean>;
  loadFromCloud: () => Promise<boolean>;
}

function prepareOpening(positionData:Omit<Position,'id'|'createdAt'|'updatedAt'>,quote?:Position['quote']) {
  const date = getBusinessDate();
  const price = roundPrice(positionData.currentPrice);
  const createdAt = getNow();
  // Use provided buyDate or fall back to today
  const buyDate = positionData.buyDate
    ? new Date(positionData.buyDate).toISOString()
    : createdAt;

  const newPosition: Position = {
    ...positionData,
    id: uuidv4(),
    quantity: roundQuantity(positionData.quantity),
    avgCost: roundPrice(positionData.avgCost),
    currentPrice: price,
    quote:quote ?? {source:"手工录入",timestamp:createdAt,tier:"manual"},
    buyDate: positionData.buyDate || date,
    ...legacyBaselines(price, date),
    createdAt,
    updatedAt: createdAt,
  };

  // Create a lot for this position (manual entry = single buy event)
  const newLot: Lot = {
    id: uuidv4(),
    positionId: newPosition.id,
    quantity: roundQuantity(positionData.quantity),
    remainingQuantity: roundQuantity(positionData.quantity),
    price: roundPrice(positionData.avgCost),
    fees: 0,
    opening:true,
    fxToCny:positionData.openingFx,
    executedAt: buyDate,
    createdAt,
  };

  return {newPosition,newLot};
}

const getNow = () => new Date().toISOString();

// Both hydration paths defer this migration. Read the active ledger when the
// callback runs so that repeated loads cannot append the same lots twice.
function backfillMissingLots() {
  const { lots, positions } = useAppStore.getState();
  const linked = new Set(lots.map(lot => lot.positionId));
  const missing = positions.filter(position => !linked.has(position.id));
  if (!missing.length) return;

  const createdAt = getNow();
  const added: Lot[] = missing.map(p => ({
    id: uuidv4(),
    positionId: p.id,
    quantity: p.quantity,
    remainingQuantity: p.quantity,
    price: p.avgCost,
    fees: 0,
    executedAt: p.buyDate ? new Date(p.buyDate).toISOString() : p.createdAt,
    createdAt,
  }));
  useAppStore.setState({ lots: [...lots, ...added] });
}

type TradeRollbackState = Pick<AppState, 'accounts' | 'positions' | 'trades' | 'lots' | 'economicEvents'>;

function rollbackLatestTrade(state: TradeRollbackState, tradeId: string): { success: true; state: TradeRollbackState; trade: Trade } | { success: false; error: string } {
  const trade = state.trades.find((item) => item.id === tradeId);
  if (!trade) return { success: false, error: `Trade with id ${tradeId} not found` };
  const tradeTime = new Date(trade.executedAt).getTime();
  const laterRelatedTrade = state.trades.some((item) => item.id !== trade.id
    && item.accountId === trade.accountId && item.symbol === trade.symbol && item.assetType === trade.assetType
    && (new Date(item.executedAt).getTime() > tradeTime || (item.executedAt === trade.executedAt && item.createdAt > trade.createdAt)));
  if (laterRelatedTrade) return { success: false, error: '只能编辑或删除该持仓的最新一笔交易，请先处理后续交易。' };

  const account = state.accounts.find((item) => item.id === trade.accountId);
  if (!account) return { success: false, error: '交易关联账户不存在，无法安全回滚。' };
  const currentPosition = state.positions.find((item) => item.accountId === trade.accountId && item.symbol === trade.symbol && item.assetType === trade.assetType);
  const positionId = trade.positionId || currentPosition?.id;
  if (!positionId) return { success: false, error: '旧交易缺少持仓关联，无法安全回滚。请保留记录并通过账户调整修正。' };

  let positions = [...state.positions];
  let lots = [...state.lots];
  let balance = account.balance;

  if (trade.type === 'buy') {
    if (!currentPosition || currentPosition.quantity < trade.quantity) return { success: false, error: '当前持仓不足以撤销这笔买入，可能存在手工修改。' };
    const linkedIndex = lots.findIndex((lot) => lot.sourceTradeId === trade.id);
    const fallbackIndex = [...lots].map((lot, index) => ({ lot, index })).reverse().find(({ lot }) => lot.positionId === positionId
      && lot.executedAt === trade.executedAt && lot.quantity === trade.quantity && lot.price === trade.price)?.index ?? -1;
    const lotIndex = linkedIndex >= 0 ? linkedIndex : fallbackIndex;
    if (lotIndex < 0) return { success: false, error: '找不到该买入对应的批次，无法安全回滚。' };
    balance = roundCurrency(balance + (trade.settlementCny ?? trade.total) + trade.fees);
    const newQuantity = roundQuantity(currentPosition.quantity - trade.quantity);
    if (newQuantity <= 0) positions = positions.filter((item) => item.id !== currentPosition.id);
    else {
      const previousCost = lots.filter((l,i)=>i!==lotIndex && l.positionId===positionId && !l.deletedAt)
        .reduce((n,l)=>n+lotCostPrice(l,state.trades)*l.remainingQuantity,0);
      positions = positions.map((item) => item.id === currentPosition.id
        ? { ...item, quantity: newQuantity, avgCost: roundPrice(previousCost / newQuantity), updatedAt: getNow() }
        : item);
    }
    lots = lots.filter((_, index) => index !== lotIndex);
  } else {
    balance = roundCurrency(balance - ((trade.settlementCny ?? trade.total) - trade.fees));
    let quantityToRestore = roundQuantity(trade.quantity);
    const candidates = lots.map((lot, index) => ({ lot, index }))
      .filter(({ lot }) => lot.positionId === positionId)
      .sort((a, b) => new Date(b.lot.executedAt).getTime() - new Date(a.lot.executedAt).getTime());
    for (const { lot, index } of candidates) {
      if (quantityToRestore <= 0) break;
      const restored = Math.min(roundQuantity(lot.quantity - lot.remainingQuantity), quantityToRestore);
      if (restored <= 0) continue;
      lots[index] = { ...lot, remainingQuantity: roundQuantity(lot.remainingQuantity + restored), deletedAt: undefined };
      quantityToRestore = roundQuantity(quantityToRestore - restored);
    }
    if (quantityToRestore > 0) return { success: false, error: '买入批次不足，无法安全回滚这笔卖出。' };
    const restoredLots = lots.filter((lot) => lot.positionId === positionId && lot.remainingQuantity > 0);
    const restoredQuantity = roundQuantity(restoredLots.reduce((sum, lot) => sum + lot.remainingQuantity, 0));
    const restoredAvgCost = restoredQuantity > 0 ? roundPrice(restoredLots.reduce((sum, lot) => sum + lot.remainingQuantity * lotCostPrice(lot,state.trades), 0) / restoredQuantity) : trade.price;
    if (currentPosition) {
      positions = positions.map((item) => item.id === currentPosition.id ? { ...item, quantity: roundQuantity(item.quantity + trade.quantity), avgCost: restoredAvgCost, updatedAt: getNow() } : item);
    } else {
      const price = roundPrice(trade.price);
      positions.push({
        id: positionId, accountId: trade.accountId, assetType: trade.assetType, symbol: trade.symbol, name: trade.name,
        quantity: restoredQuantity, avgCost: restoredAvgCost, currentPrice: price,
        ...legacyBaselines(price),
        createdAt: restoredLots[0]?.createdAt || getNow(), updatedAt: getNow(),
      });
    }
  }

  return { success: true, trade, state: {
    accounts: state.accounts.map((item) => item.id === account.id ? { ...item, balance, updatedAt: getNow() } : item),
    positions, lots, trades: state.trades.filter((item) => item.id !== trade.id),
    economicEvents: state.economicEvents.filter((event) => event.id !== trade.id),
  } };
}

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
  // Initial state
  accounts: [],
  positions: [],
  snapshots: [],
  trades: [],
  transfers: [],
  targetAllocations: [],
  lots: [],
  priceSnapshots: [],
  economicEvents: [],
  cashAdjustments: [],
  _hasLoadedFromCloud: false,
  _lastSyncedAt: null,
  _lastCloudUpdatedAt: null,
  _hasUnsyncedChanges: false,
  _syncStatus: 'local',
  _syncError: null,
  _pendingCloudData: null,
  _pendingCloudUpdatedAt: null,
  _pendingCloudMeta: null,
  _cloudMeta: null,

  resolveSyncConflict: async (choice) => {
    const state = get();
    if (choice === 'cloud' && state._pendingCloudData) {
      const d = state._pendingCloudData;
      set({ accounts: d.accounts || [], positions: d.positions || [], snapshots: d.snapshots || [], trades: d.trades || [], transfers: d.transfers || [], targetAllocations: d.targetAllocations || [], lots: d.lots || [], priceSnapshots: d.priceSnapshots || [], economicEvents: d.economicEvents || [], cashAdjustments: d.cashAdjustments || [], _hasUnsyncedChanges: false, _syncStatus: 'synced', _syncError: null, _lastCloudUpdatedAt: state._pendingCloudUpdatedAt, _cloudMeta: state._pendingCloudMeta, _pendingCloudData: null, _pendingCloudUpdatedAt: null, _pendingCloudMeta: null });
      return true;
    }
    if (choice === 'local') {
      set({ _cloudMeta: state._pendingCloudMeta, _pendingCloudData: null, _pendingCloudUpdatedAt: null, _pendingCloudMeta: null });
      return get().forceSyncNow();
    }
    return false;
  },

  // Cloud sync
  syncToCloud: () => get().forceSyncNow(),

  // Force sync immediately (no debounce)
  forceSyncNow: async () => {
    if (!cloudUserId) return false;
    if (syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
    set({ _syncStatus: 'syncing', _syncError: null });
    const state = get();
    const data = serializeStoreState(state);
    const nextMeta = advanceSyncMeta(state._cloudMeta);
    const success = await cloudSyncToCloud(cloudUserId, data, nextMeta);
    if (success) {
      const now = new Date().toISOString();
      set({ _lastSyncedAt: now, _lastCloudUpdatedAt: now, _cloudMeta: nextMeta, _hasUnsyncedChanges: false, _syncStatus: 'synced', _syncError: null });
    } else {
      set({ _hasUnsyncedChanges: true, _syncStatus: 'error', _syncError: '同步失败，本地数据已保留，可稍后重试。' });
    }
    return success;
  },

  loadFromCloud: async () => {
    if (!cloudUserId) return false;

    const cloudData = await cloudLoadFromCloud(cloudUserId);
    if (cloudData) {
      const state = get();
      if (state._hasUnsyncedChanges && state._cloudMeta?.revision === cloudData.meta?.revision && state._cloudMeta) {
        return get().forceSyncNow();
      }
      if (state._hasUnsyncedChanges) {
        set({ _hasLoadedFromCloud: true, _syncStatus: 'conflict', _syncError: '云端和本地都有新改动，请选择保留版本。', _pendingCloudData: cloudData.data, _pendingCloudUpdatedAt: cloudData.updatedAt, _pendingCloudMeta: cloudData.meta || null });
        return false;
      }
      const payload = cloudData.data;
      set({
        accounts: payload.accounts || [], positions: payload.positions || [], snapshots: payload.snapshots || [], trades: payload.trades || [],
        transfers: payload.transfers || [], targetAllocations: payload.targetAllocations || [], lots: payload.lots || [],
        priceSnapshots: payload.priceSnapshots || [], economicEvents: payload.economicEvents || [], cashAdjustments: payload.cashAdjustments || [],
        _hasLoadedFromCloud: true, _lastSyncedAt: new Date().toISOString(), _lastCloudUpdatedAt: cloudData.updatedAt,
        _hasUnsyncedChanges: false, _syncStatus: 'synced', _syncError: null,
        _cloudMeta: cloudData.meta || null,
      });
      setTimeout(backfillMissingLots, 0);
      return true;
    }
    set({ _hasLoadedFromCloud: true });
    return false;
  },

  // Account actions
  addAccount: (accountData) => {
    const newAccount: Account = {
      ...accountData,
      id: uuidv4(),
      createdAt: getNow(),
      updatedAt: getNow(),
    };
    set((state) => ({
      accounts: [...state.accounts, newAccount],
    }));
    scheduleCloudSync();
    return { success: true, data: newAccount };
  },

  updateAccount: (id, updates) => {
    const account = get().accounts.find((a) => a.id === id);
    if (!account) {
      return { success: false, error: `Account with id ${id} not found` };
    }
    const updatedAccount: Account = {
      ...account,
      ...updates,
      updatedAt: getNow(),
    };
    set((state) => ({
      accounts: state.accounts.map((a) => (a.id === id ? updatedAccount : a)),
    }));
    scheduleCloudSync();
    return { success: true, data: updatedAccount };
  },

  deleteAccount: (id) => {
    const state = get();
    const exists = state.accounts.some((a) => a.id === id);
    if (!exists) {
      return { success: false, error: `Account with id ${id} not found` };
    }
    const relatedPositions = state.positions.filter((position) => position.accountId === id).length;
    const relatedTrades = state.trades.filter((trade) => trade.accountId === id).length;
    const relatedTransfers = state.transfers.filter((transfer) => transfer.fromAccountId === id || transfer.toAccountId === id).length;
    if (state.cashAdjustments.some((entry) => entry.accountId === id)) {
      return { success: false, error: '账户仍有关联收益或费用，请先处理关联记录。' };
    }
    if (relatedPositions || relatedTrades || relatedTransfers) {
      return { success: false, error: `账户仍有关联数据（持仓 ${relatedPositions}、交易 ${relatedTrades}、转账 ${relatedTransfers}），请先处理关联记录。` };
    }
    set((current) => ({ accounts: current.accounts.filter((account) => account.id !== id) }));
    scheduleCloudSync();
    return { success: true, data: id };
  },

  // Position actions
  importPositions: (accountId,rows,rates) => {
    const {positions,accounts}=get();
    if (!accounts.some(a=>a.id===accountId)) return {success:false,error:'请选择有效的导入账户。'};
    if (!rows.length || rows.length>maxRows) return {success:false,error:'请勾选 1 至 30 条持仓。'};
    const today=getBusinessDate();
    const batch:ReturnType<typeof prepareOpening>[]=[];
    for (const row of rows) {
      const error=validateImport(row,accountId,positions,rows,today);
      if (error) return {success:false,error};
      const fx=rateOf(rates,row.currency);
      const buyDate=row.buyDate || today;
      const input:Opening={accountId,symbol:row.symbol,name:row.name.trim(),currency:row.currency,
        assetType:row.assetType==='fund'?'fund':'stock',buyDate,quantity:Number(row.quantity),
        avgCost:Number(row.avgCost),currentPrice:Number(row.currentPrice),
        openingFx:buyDate===today && validRate(fx)?fx:undefined};
      batch.push(prepareOpening(input,row.quote ?? {source:'导入持仓 · 核对价',tier:'manual',timestamp:getNow()}));
    }
    const added=batch.map(item=>item.newPosition);
    set(state=>({positions:[...state.positions,...added],lots:[...state.lots,...batch.map(item=>item.newLot)]}));
    scheduleCloudSync();
    return {success:true,data:added};
  },

  addPosition: (positionData) => {
    const {newPosition,newLot}=prepareOpening(positionData);
    set((state) => ({
      positions: [...state.positions, newPosition],
      lots: [...state.lots, newLot],
    }));
    scheduleCloudSync();
    return { success: true, data: newPosition };
  },

  updatePosition: (id, updates) => {
    const position = get().positions.find((p) => p.id === id);
    if (!position) {
      return { success: false, error: `Position with id ${id} not found` };
    }
    // Round price fields to 4 decimal places
    const roundedUpdates: Partial<Position> = {};
    if (updates.currentPrice !== undefined) {
      roundedUpdates.currentPrice = roundPrice(updates.currentPrice);
      if (!updates.quote && roundedUpdates.currentPrice!==position.currentPrice) {
        roundedUpdates.quote={source:'手工录入',timestamp:getNow(),tier:'manual'};
      }
    }
    if (updates.avgCost !== undefined) {
      roundedUpdates.avgCost = roundPrice(updates.avgCost);
    }
    if (updates.quantity !== undefined) {
      roundedUpdates.quantity = roundQuantity(updates.quantity);
    }

    const dateChanged = updates.buyDate !== undefined && updates.buyDate !== position.buyDate;
    if (dateChanged || updates.currentPrice !== undefined || !position.dailyBasePrice) {
      Object.assign(roundedUpdates, updateLegacyBaselines(position, roundedUpdates.currentPrice, dateChanged));
    }

    // A locked opening rate is valid only for the original entry date.
    if (dateChanged) roundedUpdates.openingFx=updates.openingFx;
    const updatedPosition: Position = {
      ...position,
      ...updates,
      ...roundedUpdates,
      updatedAt: getNow(),
    };
    set((state) => ({
      positions: state.positions.map((p) => (p.id === id ? updatedPosition : p)),
      lots: state.lots.map(l=>{
        if (updates.quantity===undefined && updates.avgCost===undefined && updates.buyDate===undefined) return l;
        if (l.positionId!==id || l.sourceTradeId || state.trades.some(t=>t.positionId===id)) return l;
        return {...l,opening:true,quantity:updatedPosition.quantity,remainingQuantity:updatedPosition.quantity,
          price:updatedPosition.avgCost,executedAt:updatedPosition.buyDate || l.executedAt,
          fxToCny:dateChanged ? updatedPosition.openingFx : l.fxToCny};
      }),
    }));
    scheduleCloudSync();
    return { success: true, data: updatedPosition };
  },

  deletePosition: (id) => {
    const state = get();
    const position = state.positions.find((item) => item.id === id);
    if (!position) {
      return { success: false, error: `Position with id ${id} not found` };
    }
    const relatedTrades = state.trades.filter((trade) => trade.positionId === id
      || (trade.accountId === position.accountId && trade.symbol === position.symbol && trade.assetType === position.assetType));
    if (relatedTrades.length > 0) {
      return { success: false, error: `该持仓关联 ${relatedTrades.length} 笔交易，请通过交易回滚清仓，不能直接删除。` };
    }
    set((current) => ({
      positions: current.positions.filter((item) => item.id !== id),
      lots: current.lots.filter((lot) => lot.positionId !== id),
    }));
    scheduleCloudSync();
    return { success: true, data: id };
  },

  // Snapshot actions
  addSnapshot: (snapshotData) => {
    const newSnapshot: Snapshot = {
      ...snapshotData,
      id: uuidv4(),
      createdAt: getNow(),
    };
    set((state) => ({
      snapshots: [...state.snapshots, newSnapshot].sort(
        (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
      ),
    }));
    scheduleCloudSync();
    return { success: true, data: newSnapshot };
  },

  updateSnapshot: (id, updates) => {
    const snapshot = get().snapshots.find((s) => s.id === id);
    if (!snapshot) {
      return { success: false, error: `Snapshot with id ${id} not found` };
    }
    const updatedSnapshot: Snapshot = {
      ...snapshot,
      ...updates,
    };
    set((state) => ({
      snapshots: state.snapshots
        .map((s) => (s.id === id ? updatedSnapshot : s))
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()),
    }));
    scheduleCloudSync();
    return { success: true, data: updatedSnapshot };
  },

  deleteSnapshot: (id) => {
    const exists = get().snapshots.some((s) => s.id === id);
    if (!exists) {
      return { success: false, error: `Snapshot with id ${id} not found` };
    }
    set((state) => ({
      snapshots: state.snapshots.filter((s) => s.id !== id),
    }));
    scheduleCloudSync();
    return { success: true, data: id };
  },

  // Trade actions
  addTrade: (tradeData) => {
    const newTrade: Trade = {
      ...tradeData,
      id: uuidv4(),
      createdAt: getNow(),
    };
    set((state) => ({
      trades: [...state.trades, newTrade].sort(
        (a, b) => new Date(b.executedAt).getTime() - new Date(a.executedAt).getTime()
      ),
    }));
    scheduleCloudSync();
    return { success: true, data: newTrade };
  },

  executeTrade: (tradeData) => {
    const { accounts, positions } = get();

    // Get account
    const account = accounts.find((a) => a.id === tradeData.accountId);
    if (!account) {
      return { success: false, error: '账户不存在' };
    }

    const settled = tradeData.settlementCny ?? tradeData.total;
    if (tradeData.settlementCny != null && (account.currency !== 'CNY' || !Number.isFinite(settled) || settled <= 0)) {
      return { success: false, error: '请核对港股通人民币结算金额' };
    }
    if (get().trades.some(t => t.accountId === tradeData.accountId && t.symbol === tradeData.symbol &&
      t.assetType === tradeData.assetType && Date.parse(t.executedAt) > Date.parse(tradeData.executedAt) &&
      (t.type === 'sell' || tradeData.type === 'sell'))) {
      return { success:false,error:'这笔补录会改变后续持仓批次，请按成交时间顺序记录买卖。' };
    }
    const totalCost = roundCurrency(settled + tradeData.fees);

    // Check balance for buy orders
    if (tradeData.type === 'buy') {
      if (account.balance < totalCost) {
        return { success: false, error: `余额不足，当前余额 ${account.balance.toFixed(2)} ${account.currency}，需要 ${totalCost.toFixed(2)} ${account.currency}` };
      }
    } else {
      // For sell, check if position has enough quantity
      const position = positions.find(
        (p) => p.accountId === tradeData.accountId &&
               p.symbol === tradeData.symbol &&
               p.assetType === tradeData.assetType
      );
      if (!position) {
        return { success: false, error: '找不到对应的持仓' };
      }
      if (position.quantity < tradeData.quantity) {
        return { success: false, error: `持仓不足，当前持有 ${position.quantity}，需要卖出 ${tradeData.quantity}` };
      }
    }

    // Create the trade
    const newTrade: Trade = {
      ...tradeData,
      id: uuidv4(),
      createdAt: getNow(),
    };

    let updatedPosition: Position | undefined;
    let updatedBalance = account.balance;

    // Update position, account balance, and lots
    set((state) => {
      const currentAccount = state.accounts.find((a) => a.id === tradeData.accountId);
      if (!currentAccount) return state;

      let newPositions = [...state.positions];
      let newAccounts = [...state.accounts];
      let newLots = [...state.lots];
      const newTrades = [...state.trades, newTrade].sort(
        (a, b) => new Date(b.executedAt).getTime() - new Date(a.executedAt).getTime()
      );

      if (tradeData.type === 'buy') {
        // Deduct from account balance
        newAccounts = newAccounts.map((a) =>
          a.id === tradeData.accountId
            ? { ...a, balance: roundCurrency(a.balance - totalCost), updatedAt: getNow() }
            : a
        );
        updatedBalance = roundCurrency(currentAccount.balance - totalCost);

        // Find existing position or create new one
        const existingPosition = state.positions.find(
          (p) => p.accountId === tradeData.accountId &&
                 p.symbol === tradeData.symbol &&
                 p.assetType === tradeData.assetType
        );

        if (existingPosition) {
          newTrade.positionId = existingPosition.id;
          // Update position: recalculate average cost
          const newQuantity = roundQuantity(existingPosition.quantity + tradeData.quantity);
          const previousLots=newLots.filter(l=>l.positionId===existingPosition.id && !l.deletedAt && l.remainingQuantity>0);
          const covered=previousLots.reduce((n,l)=>n+l.remainingQuantity,0);
          const existingCost=Math.abs(covered-existingPosition.quantity)<1e-6 ? previousLots.reduce((n,l)=>n+lotCostPrice(l,state.trades)*l.remainingQuantity,0)
            :existingPosition.avgCost*existingPosition.quantity;
          const newTotalCost = existingCost + purchaseCost(tradeData)*tradeData.quantity;
          const newAvgCost = roundPrice(newTotalCost / newQuantity);


          const updated = {
            ...existingPosition,
            quantity: newQuantity,
            avgCost: newAvgCost,
            // An execution changes shares and cost, never an existing valuation quote.
            updatedAt: getNow(),
          };
          newPositions = newPositions.map((p) =>
            p.id === existingPosition.id ? updated : p
          );
          updatedPosition = updated;

          // Create a new buy lot for this purchase
          const newLot: Lot = {
            id: uuidv4(),
            positionId: existingPosition.id,
            quantity: roundQuantity(tradeData.quantity),
            remainingQuantity: roundQuantity(tradeData.quantity),
            price: roundPrice(tradeData.price),
            fees: roundCurrency(tradeData.fees),
            unitCost:purchaseCost(tradeData),
            executedAt: tradeData.executedAt,
            createdAt: getNow(),
            sourceTradeId: newTrade.id,
          };
          newLots.push(newLot);
        } else {
          // Create new position
          const price = roundPrice(tradeData.price);
          const newPos: Position = {
            id: uuidv4(),
            accountId: tradeData.accountId,
            assetType: tradeData.assetType,
            symbol: tradeData.symbol,
            name: tradeData.name,
            quantity: roundQuantity(tradeData.quantity),
            avgCost: roundPrice(purchaseCost(tradeData)),
            currentPrice: price,
            quote:{source:'首次成交暂估',timestamp:tradeData.executedAt,tier:'estimate'},
            ...legacyBaselines(price),
            createdAt: getNow(),
            updatedAt: getNow(),
          };
          newPositions.push(newPos);
          updatedPosition = newPos;
          newTrade.positionId = newPos.id;

          // Create a new buy lot
          const newLot: Lot = {
            id: uuidv4(),
            positionId: newPos.id,
            quantity: roundQuantity(tradeData.quantity),
            remainingQuantity: roundQuantity(tradeData.quantity),
            price: roundPrice(tradeData.price),
            fees: roundCurrency(tradeData.fees),
            unitCost:purchaseCost(tradeData),
            executedAt: tradeData.executedAt,
            createdAt: getNow(),
            sourceTradeId: newTrade.id,
          };
          newLots.push(newLot);
        }
      } else {
        // Sell: Add to account balance
        const proceeds = roundCurrency(settled - tradeData.fees);
        newAccounts = newAccounts.map((a) =>
          a.id === tradeData.accountId
            ? { ...a, balance: roundCurrency(a.balance + proceeds), updatedAt: getNow() }
            : a
        );
        updatedBalance = roundCurrency(currentAccount.balance + proceeds);

        // Find and update position
        const existingPosition = state.positions.find(
          (p) => p.accountId === tradeData.accountId &&
                 p.symbol === tradeData.symbol &&
                 p.assetType === tradeData.assetType
        );

        if (existingPosition) {
          newTrade.positionId = existingPosition.id;
          // FIFO sell: reduce lots in chronological order
          let remainingToSell = roundQuantity(tradeData.quantity);
          newLots = newLots.sort((a,b) => Date.parse(a.executedAt)-Date.parse(b.executedAt) || Date.parse(a.createdAt)-Date.parse(b.createdAt)).map((lot) => {
            if (lot.positionId !== existingPosition.id || lot.deletedAt || lot.remainingQuantity <= 0) {
              return lot;
            }
            if (remainingToSell <= 0) return lot;

            if (lot.remainingQuantity <= remainingToSell) {
              // Fully consume this lot
              remainingToSell = roundQuantity(remainingToSell - lot.remainingQuantity);
              return { ...lot, remainingQuantity: 0 };
            } else {
              // Partially consume this lot
              const soldFromThisLot = remainingToSell;
              remainingToSell = 0;
              return { ...lot, remainingQuantity: roundQuantity(lot.remainingQuantity - soldFromThisLot) };
            }
          });

          const newQuantity = roundQuantity(existingPosition.quantity - tradeData.quantity);

          if (newQuantity <= 0) {
            // Remove position if fully sold; soft-delete remaining lots
            newPositions = newPositions.filter((p) => p.id !== existingPosition.id);
            newLots = newLots.map((lot) =>
              lot.positionId === existingPosition.id && !lot.deletedAt
                ? { ...lot, remainingQuantity: 0, deletedAt: getNow() }
                : lot
            );
            updatedPosition = undefined;
          } else {
            const remaining = newLots.filter(l => l.positionId === existingPosition.id && !l.deletedAt && l.remainingQuantity > 0);
            const units = remaining.reduce((sum,l)=>sum+l.remainingQuantity,0);
            const updated = {
              ...existingPosition,
              avgCost: Math.abs(units-newQuantity)<0.000001
                ? roundPrice(remaining.reduce((sum,l)=>sum+lotCostPrice(l,newTrades)*l.remainingQuantity,0)/newQuantity)
                : existingPosition.avgCost,
              quantity: newQuantity,
              updatedAt: getNow(),
            };
            newPositions = newPositions.map((p) =>
              p.id === existingPosition.id ? updated : p
            );
            updatedPosition = updated;
          }
        }
      }

      return {
        positions: newPositions,
        accounts: newAccounts,
        trades: newTrades,
        lots: newLots,
        economicEvents: [...state.economicEvents, {
          id: newTrade.id,
          type: tradeData.type === 'buy' ? 'buy' : 'sell',
          occurredAt: tradeData.executedAt,
          businessDate: getBusinessDate(new Date(tradeData.executedAt)),
          createdAt: getNow(),
          source: 'user',
          status: 'posted',
          idempotencyKey: newTrade.id,
          accountId: tradeData.accountId,
          positionId: newTrade.positionId,
          symbol: tradeData.symbol,
          assetType: tradeData.assetType,
          quantity: createQuantity(tradeData.quantity),
          price: createMoney(tradeData.price, { currency: tradeData.settlementCny != null ? 'HKD' : account.currency }),
          fees: createMoney(tradeData.fees, { currency: account.currency }),
        } as EconomicEvent],
      };
    });

    scheduleCloudSync();

    return {
      success: true,
      trade: newTrade,
      position: updatedPosition,
      accountBalance: updatedBalance,
    };
  },

  updateTrade: (id, updates) => {
    const originalState = get();
    const rollback = rollbackLatestTrade(originalState, id);
    if (!rollback.success) return { success: false, error: rollback.error };
    set(rollback.state);
    const replacement = get().executeTrade({ ...rollback.trade, ...updates });
    if (!replacement.success || !replacement.trade) {
      set({
        accounts: originalState.accounts, positions: originalState.positions, trades: originalState.trades,
        lots: originalState.lots, economicEvents: originalState.economicEvents,
      });
      return { success: false, error: replacement.error || '更新交易失败，原交易已保留。' };
    }
    scheduleCloudSync();
    return { success: true, data: replacement.trade };
  },

  deleteTrade: (id) => {
    const rollback = rollbackLatestTrade(get(), id);
    if (!rollback.success) return { success: false, error: rollback.error };
    set(rollback.state);
    scheduleCloudSync();
    return { success: true, data: id };
  },

  // Transfer actions (资金转入转出)
  addTransfer: (transferData) => {
    const { fromAccountId, toAccountId, amount } = transferData;

    // Validate system accounts exist
    const fromAccount = fromAccountId !== 'external'
      ? get().accounts.find((a) => a.id === fromAccountId)
      : null;
    const toAccount = toAccountId !== 'external'
      ? get().accounts.find((a) => a.id === toAccountId)
      : null;

    // 内部转账：两个都是系统账户
    if (fromAccountId !== 'external' && toAccountId !== 'external') {
      if (!fromAccount) {
        return { success: false, error: '转出账户不存在' };
      }
      if (!toAccount) {
        return { success: false, error: '转入账户不存在' };
      }
      if (fromAccount.currency !== toAccount.currency) {
        return { success: false, error: '账户间转账仅支持相同币种，请分别记录实际转出和转入金额。' };
      }
      if (fromAccountId === toAccountId) {
        return { success: false, error: '转出和转入账户不能相同' };
      }
      if (fromAccount.balance < amount) {
        return { success: false, error: `余额不足，当前余额 ${fromAccount.balance.toFixed(2)} ${fromAccount.currency}` };
      }
    }

    // 向外部转出：fromAccount 是系统账户
    if (fromAccountId !== 'external' && toAccountId === 'external') {
      if (!fromAccount) {
        return { success: false, error: '转出账户不存在' };
      }
      if (fromAccount.balance < amount) {
        return { success: false, error: `余额不足，当前余额 ${fromAccount.balance.toFixed(2)} ${fromAccount.currency}` };
      }
    }

    // 从外部转入：toAccount 是系统账户
    if (fromAccountId === 'external' && toAccountId !== 'external') {
      if (!toAccount) {
        return { success: false, error: '转入账户不存在' };
      }
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      return { success: false, error: '金额必须大于0' };
    }

    if (transferData.currency !== (fromAccount ?? toAccount)?.currency ||
        (transferData.fxToCny != null && (!Number.isFinite(transferData.fxToCny) || transferData.fxToCny<=0))) {
      return {success:false,error:'请核对账户币种和汇率'};
    }

    // Create transfer record
    const newTransfer: Transfer = {
      ...transferData,
      id: uuidv4(),
      createdAt: getNow(),
    };

    // Update balances - only update system accounts
    set((state) => ({
      transfers: [...state.transfers, newTransfer],
      accounts: state.accounts.map((a) => {
        // 向外部转出：减少转出账户余额
        if (fromAccountId !== 'external' && a.id === fromAccountId) {
          return { ...a, balance: roundCurrency(a.balance - amount), updatedAt: getNow() };
        }
        // 从外部转入：增加转入账户余额
        if (toAccountId !== 'external' && a.id === toAccountId) {
          return { ...a, balance: roundCurrency(a.balance + amount), updatedAt: getNow() };
        }
        return a;
      }),
    }));

    scheduleCloudSync();
    return { success: true, data: newTransfer };
  },

  deleteTransfer: (id) => {
    const transfer = get().transfers.find((t) => t.id === id);
    if (!transfer) {
      return { success: false, error: '转账记录不存在' };
    }

    // Reverse the transfer - only update system accounts
    set((state) => ({
      transfers: state.transfers.filter((t) => t.id !== id),
      accounts: state.accounts.map((a) => {
        // 向外部转出的反向：增加原转出账户余额
        if (transfer.fromAccountId !== 'external' && a.id === transfer.fromAccountId) {
          return { ...a, balance: roundCurrency(a.balance + transfer.amount), updatedAt: getNow() };
        }
        // 从外部转入的反向：减少原转入账户余额
        if (transfer.toAccountId !== 'external' && a.id === transfer.toAccountId) {
          return { ...a, balance: roundCurrency(a.balance - transfer.amount), updatedAt: getNow() };
        }
        return a;
      }),
    }));

    scheduleCloudSync();
    return { success: true, data: id };
  },

  addCashAdjustment: (adjustmentData) => {
    const account = get().accounts.find((item) => item.id === adjustmentData.accountId);
    if (!account) return { success: false, error: '账户不存在' };
    if (!Number.isFinite(adjustmentData.amount) || adjustmentData.amount <= 0) return { success: false, error: '金额必须大于 0' };
    const income = adjustmentData.category === 'dividend' || adjustmentData.category === 'interest';
    const signedAmount = income ? adjustmentData.amount : -adjustmentData.amount;
    if (!income && account.balance < adjustmentData.amount) return { success: false, error: '账户余额不足' };
    const adjustment: CashAdjustment = { ...adjustmentData, id: uuidv4(), createdAt: getNow() };
    set((state) => ({
      cashAdjustments: [...state.cashAdjustments, adjustment].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)),
      accounts: state.accounts.map((item) => item.id === account.id ? { ...item, balance: roundCurrency(item.balance + signedAmount), updatedAt: getNow() } : item),
      economicEvents: [...state.economicEvents, createCashEvent({
        id: adjustment.id,
        accountId: adjustment.accountId,
        amount: signedAmount,
        currency: normalizeCurrency(adjustment.currency),
        type: 'manual_balance_adjustment',
        occurredAt: adjustment.occurredAt,
        metadata: { category: adjustment.category, symbol: adjustment.symbol, note: adjustment.note },
      })],
    }));
    scheduleCloudSync();
    return { success: true, data: adjustment };
  },

  deleteCashAdjustment: (id) => {
    const adjustment = get().cashAdjustments.find((item) => item.id === id);
    if (!adjustment) return { success: false, error: '收益或费用记录不存在' };
    const income = adjustment.category === 'dividend' || adjustment.category === 'interest';
    const reversal = income ? -adjustment.amount : adjustment.amount;
    set((state) => ({
      cashAdjustments: state.cashAdjustments.filter((item) => item.id !== id),
      accounts: state.accounts.map((item) => item.id === adjustment.accountId ? { ...item, balance: roundCurrency(item.balance + reversal), updatedAt: getNow() } : item),
      economicEvents: state.economicEvents.filter((event) => event.id !== id),
    }));
    scheduleCloudSync();
    return { success: true, data: id };
  },

  // Target allocation actions
  addTargetAllocation: (allocationData) => {
    const newAllocation: TargetAllocation = {
      ...allocationData,
      id: uuidv4(),
      createdAt: getNow(),
      updatedAt: getNow(),
    };
    set((state) => ({
      targetAllocations: [...state.targetAllocations, newAllocation],
    }));
    scheduleCloudSync();
    return { success: true, data: newAllocation };
  },

  updateTargetAllocation: (id, updates) => {
    const allocation = get().targetAllocations.find((a) => a.id === id);
    if (!allocation) {
      return { success: false, error: `Target allocation with id ${id} not found` };
    }
    const updatedAllocation: TargetAllocation = {
      ...allocation,
      ...updates,
      updatedAt: getNow(),
    };
    set((state) => ({
      targetAllocations: state.targetAllocations.map((a) =>
        a.id === id ? updatedAllocation : a
      ),
    }));
    scheduleCloudSync();
    return { success: true, data: updatedAllocation };
  },

  deleteTargetAllocation: (id) => {
    const exists = get().targetAllocations.some((a) => a.id === id);
    if (!exists) {
      return { success: false, error: `Target allocation with id ${id} not found` };
    }
    set((state) => ({
      targetAllocations: state.targetAllocations.filter((a) => a.id !== id),
    }));
    scheduleCloudSync();
    return { success: true, data: id };
  },

  // Lot actions — per-buy-point P&L tracking
  addLot: (lotData) => {
    const newLot: Lot = {
      ...lotData,
      id: uuidv4(),
      createdAt: getNow(),
    };
    set((state) => ({
      lots: [...state.lots, newLot],
    }));
    scheduleCloudSync();
    return newLot;
  },

  addPriceSnapshot: (snapshotData) => {
    const newSnapshot: PriceSnapshot = { ...snapshotData, id: uuidv4(), createdAt: getNow() };
    set((state) => ({
      priceSnapshots: [
        ...state.priceSnapshots.filter((item) => !(item.symbol === newSnapshot.symbol && item.date === newSnapshot.date)),
        newSnapshot,
      ],
    }));
    scheduleCloudSync();
    return newSnapshot;
  },

  // Bulk operations
  setAccounts: (accounts) => {
    set({ accounts });
    scheduleCloudSync();
  },
  setPositions: (positions) => {
    set({ positions });
    scheduleCloudSync();
  },
  setSnapshots: (snapshots) => {
    set({
      snapshots: [...snapshots].sort(
        (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
      ),
    });
    scheduleCloudSync();
  },
  setTrades: (trades) => {
    set({
      trades: [...trades].sort(
        (a, b) => new Date(b.executedAt).getTime() - new Date(a.executedAt).getTime()
      ),
    });
    scheduleCloudSync();
  },
  setTransfers: (transfers) => {
    set({
      transfers: [...transfers].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      ),
    });
    scheduleCloudSync();
  },
  setTargetAllocations: (targetAllocations) => {
    set({ targetAllocations });
    scheduleCloudSync();
  },

  // 登出时清空业务数据并重置同步状态
  resetAll: () => {
    set({
      accounts: [],
      positions: [],
      snapshots: [],
      trades: [],
      transfers: [],
      targetAllocations: [],
      lots: [],
      priceSnapshots: [],
      economicEvents: [],
      cashAdjustments: [],
      _hasLoadedFromCloud: false,
      _lastSyncedAt: null,
      _lastCloudUpdatedAt: null,
      _hasUnsyncedChanges: false,
      _syncStatus: 'local',
      _syncError: null,
      _cloudMeta: null,
    });
  },

  // Data export - returns all data as JSON string
  exportData: () => {
    const state = get();
    const exportObj = {
      version: 1,
      exportedAt: new Date().toISOString(),
      data: {
        ...serializeStoreState(state),
      },
    };
    return JSON.stringify(exportObj, null, 2);
  },

  // Data import - replaces all data with imported JSON
  importData: (jsonString: string): { success: boolean; message: string } => {
    try {
      const parsed = JSON.parse(jsonString);
      
      const validation = validateCloudSyncData(parsed.data);
      if (!validation.ok) return { success: false, message: `数据校验失败：${validation.error}` };
      parsed.data = validation.data;

      const { accounts = [], positions = [], snapshots = [], trades = [], targetAllocations = [] } = parsed.data;

      // Validate arrays
      if (!Array.isArray(accounts) || !Array.isArray(positions) || 
          !Array.isArray(snapshots) || !Array.isArray(trades)) {
        return { success: false, message: '数据格式错误：缺少必需字段' };
      }

      const importedLots: Lot[] = Array.isArray(parsed.data.lots) && parsed.data.lots.length > 0
        ? parsed.data.lots
        : positions.map((position: Position) => ({
            id: uuidv4(),
            positionId: position.id,
            quantity: position.quantity,
            remainingQuantity: position.quantity,
            price: position.avgCost,
            fees: 0,
            executedAt: position.buyDate ? new Date(position.buyDate).toISOString() : position.createdAt,
            createdAt: getNow(),
          }));

      // Import data
      set({
        accounts,
        positions,
        snapshots: [...snapshots].sort(
          (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
        ),
        trades: [...trades].sort(
          (a, b) => new Date(b.executedAt).getTime() - new Date(a.executedAt).getTime()
        ),
        transfers: Array.isArray(parsed.data.transfers) ? parsed.data.transfers : [],
        lots: importedLots,
        targetAllocations: Array.isArray(targetAllocations) ? targetAllocations : [],
        priceSnapshots: Array.isArray(parsed.data.priceSnapshots) ? parsed.data.priceSnapshots : [],
        economicEvents: Array.isArray(parsed.data.economicEvents) ? parsed.data.economicEvents : [],
        cashAdjustments: Array.isArray(parsed.data.cashAdjustments) ? parsed.data.cashAdjustments : [],
        _hasUnsyncedChanges: Boolean(cloudUserId),
        _syncStatus: cloudUserId ? 'dirty' : 'local',
        _syncError: null,
      });

      scheduleCloudSync();

      return { 
        success: true, 
        message: `成功导入：${accounts.length} 个账户，${positions.length} 笔持仓，${snapshots.length} 个快照，${trades.length} 笔交易` 
      };
    } catch {
      return { success: false, message: 'JSON 解析失败，请检查文件格式' };
    }
  },
}),
    {
      name: 'axia-storage',
      skipHydration: true,
      merge: (persisted, current) => {
        const state = { ...current, ...(persisted as Partial<AppState>) };
        return { ...state, positions: restoreRecordedCosts(state.positions, state.lots, state.trades) };
      },
      storage: createJSONStorage(() => ({
        getItem: (key) => localStorage.getItem(key),
        removeItem: (key) => localStorage.removeItem(key),
        setItem(key, value) {
          try {
            localStorage.setItem(key, value);
          } catch {
            window.dispatchEvent(new Event('axia-storage-error'));
          }
        },
      })),
      partialize: (state) => ({
        accounts: state.accounts,
        positions: state.positions,
        snapshots: state.snapshots,
        trades: state.trades,
        transfers: state.transfers,
        targetAllocations: state.targetAllocations,
        lots: state.lots,
        priceSnapshots: state.priceSnapshots,
        _lastSyncedAt: state._lastSyncedAt,
        _lastCloudUpdatedAt: state._lastCloudUpdatedAt,
        _hasUnsyncedChanges: state._hasUnsyncedChanges,
        _syncStatus: state._syncStatus,
        _syncError: state._syncError,
        _cloudMeta: state._cloudMeta,
        economicEvents: state.economicEvents,
        cashAdjustments: state.cashAdjustments,
      }),
      onRehydrateStorage: () => (state) => {
        if (state && typeof window !== 'undefined') setTimeout(backfillMissingLots, 0);
      },
    }
  )
);
