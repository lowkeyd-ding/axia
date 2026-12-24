import type { Account, CashAdjustment, Position, Snapshot, Trade, Transfer, TargetAllocation, Lot, PriceSnapshot } from '@/types';
import type { EconomicEvent } from '@/lib/domain/events';
import { validateCloudSyncData } from '@/lib/dataValidation';

export interface CloudSyncMeta {
  schemaVersion: number;
  revision: number;
  deviceId: string;
  updatedAt: string;
}

export interface CloudSyncData {
  accounts: Account[];
  positions: Position[];
  snapshots: Snapshot[];
  trades: Trade[];
  transfers: Transfer[];
  targetAllocations: TargetAllocation[];
  lots: Lot[];
  priceSnapshots?: PriceSnapshot[];
  economicEvents?: EconomicEvent[];
  cashAdjustments?: CashAdjustment[];
}

export interface CloudSyncPackage {
  meta: CloudSyncMeta;
  data: CloudSyncData;
}

export interface CloudSyncRecord {
  data: CloudSyncData;
  updatedAt: string | null;
  meta?: CloudSyncMeta | null;
}

export interface SyncDiffSummary {
  accounts: { added: number; removed: number; modified: number };
  positions: { added: number; removed: number; modified: number };
  trades: { added: number; removed: number; modified: number };
  transfers: { added: number; removed: number; modified: number };
  snapshots: { added: number; removed: number; modified: number };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isCloudSyncMeta(value: unknown): value is CloudSyncMeta {
  return isObject(value)
    && typeof value.schemaVersion === 'number'
    && typeof value.revision === 'number'
    && typeof value.deviceId === 'string'
    && typeof value.updatedAt === 'string';
}

/** Accept both legacy rows containing CloudSyncData and versioned rows containing { meta, data }. */
export function unwrapCloudSyncPayload(value: unknown): { data: CloudSyncData; meta: CloudSyncMeta | null } | null {
  const legacy = validateCloudSyncData(value);
  if (legacy.ok) return { data: legacy.data, meta: null };
  if (!isObject(value)) return null;
  const versioned = validateCloudSyncData(value.data);
  if (!versioned.ok) return null;
  return {
    data: versioned.data,
    meta: isCloudSyncMeta(value.meta) ? value.meta : null,
  };
}

function getDeviceId(): string {
  if (typeof window === 'undefined') return 'server-device';
  const key = 'axia-device-id';
  const existing = window.localStorage.getItem(key);
  if (existing) return existing;
  const created = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `device-${Date.now()}`;
  window.localStorage.setItem(key, created);
  return created;
}

export function advanceSyncMeta(previous?: CloudSyncMeta | null): CloudSyncMeta {
  return {
    schemaVersion: 1,
    revision: (previous?.revision || 0) + 1,
    deviceId: getDeviceId(),
    updatedAt: new Date().toISOString(),
  };
}

export function createSyncPackage(data: CloudSyncData, previous?: CloudSyncMeta | null): CloudSyncPackage {
  return { meta: advanceSyncMeta(previous), data };
}

function countObjects<T extends { id: string }>(items: T[]): Map<string, T> {
  return new Map(items.map((item) => [item.id, item]));
}

function diffCollection<T extends { id: string }>(local: T[], remote: T[]) {
  const localMap = countObjects(local);
  const remoteMap = countObjects(remote);
  let added = 0;
  let removed = 0;
  let modified = 0;

  for (const [id, item] of remoteMap.entries()) {
    const localItem = localMap.get(id);
    if (!localItem) added += 1;
    else if (JSON.stringify(localItem) !== JSON.stringify(item)) modified += 1;
  }

  for (const id of localMap.keys()) {
    if (!remoteMap.has(id)) removed += 1;
  }

  return { added, removed, modified };
}

export function summarizeSyncDiff(local: CloudSyncData, remote: CloudSyncData): SyncDiffSummary {
  return {
    accounts: diffCollection(local.accounts, remote.accounts),
    positions: diffCollection(local.positions, remote.positions),
    trades: diffCollection(local.trades, remote.trades),
    transfers: diffCollection(local.transfers, remote.transfers),
    snapshots: diffCollection(local.snapshots, remote.snapshots),
  };
}

export async function syncToCloud(userId: string, data: CloudSyncData, meta: CloudSyncMeta): Promise<boolean> {
  try {
    return await upsertCloudData(userId, data, meta);
  } catch (error) {
    console.error('[CloudSync] Failed to sync to cloud:', error);
    return false;
  }
}

export async function loadFromCloud(userId: string): Promise<CloudSyncRecord | null> {
  try {
    const response = await fetch('/api/portfolio', { cache: 'no-store', credentials: 'same-origin', headers: { 'X-Axia-Ledger': userId } });
    if (response.status === 401) return null;
    if (!response.ok) throw new Error(`Portfolio API returned ${response.status}`);
    const result = await response.json() as { record?: CloudSyncRecord | null };
    return result.record || null;
  } catch (error) {
    console.error('[CloudSync] Failed to load from cloud:', error);
    return null;
  }
}

async function upsertCloudData(userId: string, data: CloudSyncData, meta: CloudSyncMeta): Promise<boolean> {
  const response = await fetch('/api/portfolio', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Axia-Ledger': userId },
    body: JSON.stringify({ data, meta }),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({})) as { error?: string };
    console.error('[CloudSync] Save rejected:', result.error || response.statusText);
    return false;
  }
  return true;
}
