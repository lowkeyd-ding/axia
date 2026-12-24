import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { validateCloudSyncData } from '@/lib/dataValidation';
import { getCurrentUser, unauthorized } from '@/lib/server/auth';
import { query, withTransaction } from '@/lib/server/db';
import type { CloudSyncData, CloudSyncMeta } from '@/lib/sync';
import { durableRecordCount, evaluateSyncSafety, PORTFOLIO_COLLECTIONS } from '@/lib/server/syncSafety';

export const runtime = 'nodejs';

type CollectionName = typeof PORTFOLIO_COLLECTIONS[number];

function emptyData(): CloudSyncData {
  return {
    accounts: [], positions: [], snapshots: [], trades: [], transfers: [],
    targetAllocations: [], lots: [], priceSnapshots: [], economicEvents: [], cashAdjustments: [],
  };
}

// node-postgres returns BIGINT as a string. Never concatenate it with the next revision.
function parseRevision(value: string) {
  const revision = Number(value);
  if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) {
    throw new Error('Invalid ledger revision');
  }
  return revision;
}

// Cookies are shared across tabs. Reject stale tabs after a login change.
// The session remains the only source of the SQL user id.
function ledgerChanged() {
  return Response.json({ error: '登录账号已变更，请刷新页面' }, { status: 409 });
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return unauthorized();
  if (request.headers.get('X-Axia-Ledger') !== user.id) return ledgerChanged();

  try {
    // Get revision and records from the same database snapshot, even during a concurrent sync.
    const records = await query<{
      revision: string; updated_at: Date; entity_type: CollectionName | null; payload: unknown;
    }>(
      `SELECT v.revision, v.updated_at, r.entity_type, r.payload
         FROM portfolio_revisions v
         LEFT JOIN portfolio_records r ON r.user_id = v.user_id AND r.deleted_at IS NULL
        WHERE v.user_id = $1
        ORDER BY CASE WHEN r.entity_type = 'snapshots' THEN r.payload->>'date' END DESC, r.updated_at ASC`,
      [user.id],
    );
    const rev = records.rows[0];
    if (!rev || (!rev.entity_type && parseRevision(rev.revision) === 0)) {
      return Response.json({ record: null });
    }
    const data = emptyData();
    const collections = data as unknown as Record<CollectionName, unknown[]>;
    for (const row of records.rows) {
      if (row.entity_type && PORTFOLIO_COLLECTIONS.includes(row.entity_type)) collections[row.entity_type].push(row.payload);
    }
    const meta: CloudSyncMeta = {
      schemaVersion: 2,
      revision: parseRevision(rev.revision),
      deviceId: 'server',
      updatedAt: rev.updated_at.toISOString(),
    };
    return Response.json({ record: { data, meta, updatedAt: meta.updatedAt } });
  } catch (error) {
    console.error('Portfolio load failed:', error);
    return Response.json({ error: '读取数据失败' }, { status: 503 });
  }
}

async function lockRevision(client: PoolClient, userId: string) {
  await client.query('INSERT INTO portfolio_revisions (user_id, revision) VALUES ($1, 0) ON CONFLICT DO NOTHING', [userId]);
  const result = await client.query<{ revision: string }>('SELECT revision FROM portfolio_revisions WHERE user_id = $1 FOR UPDATE', [userId]);
  return parseRevision(result.rows[0].revision);
}

export async function PUT(request: Request) {
  const user = await getCurrentUser();
  if (!user) return unauthorized();
  if (request.headers.get('X-Axia-Ledger') !== user.id) return ledgerChanged();

  try {
    const body = await request.json() as { data?: unknown; meta?: CloudSyncMeta; allowEmptyOverwrite?: boolean };
    const validation = validateCloudSyncData(body.data);
    if (!validation.ok) return Response.json({ error: `数据校验失败：${validation.error}` }, { status: 400 });
    const incoming = validation.data;

    const result = await withTransaction(async (client) => {
      const currentRevision = await lockRevision(client, user.id);
      const requestedRevision = body.meta?.revision;
      const countResult = await client.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM portfolio_records WHERE user_id = $1 AND deleted_at IS NULL',
        [user.id],
      );
      const previousCount = Number(countResult.rows[0]?.count || 0);
      const nextCount = durableRecordCount(incoming);
      const safety = evaluateSyncSafety({ currentRevision, requestedRevision, previousRecordCount: previousCount, nextRecordCount: nextCount, allowEmptyOverwrite: body.allowEmptyOverwrite === true });
      if (safety === 'revision_conflict') return { conflict: true as const, revision: currentRevision };
      if (safety === 'empty_overwrite') return { emptyRejected: true as const, revision: currentRevision };

      for (const entityType of PORTFOLIO_COLLECTIONS) {
        const items = incoming[entityType] || [];
        const ids = items.map((item) => item.id);
        for (const item of items) {
          await client.query(
            `INSERT INTO portfolio_records (user_id, entity_type, entity_id, payload, deleted_at)
             VALUES ($1, $2, $3, $4::jsonb, NULL)
             ON CONFLICT (user_id, entity_type, entity_id)
             DO UPDATE SET payload = EXCLUDED.payload, deleted_at = NULL, updated_at = NOW()`,
            [user.id, entityType, item.id, JSON.stringify(item)],
          );
        }
        if (ids.length > 0) {
          await client.query(
            `UPDATE portfolio_records SET deleted_at = NOW(), updated_at = NOW()
              WHERE user_id = $1 AND entity_type = $2 AND deleted_at IS NULL AND NOT (entity_id = ANY($3::text[]))`,
            [user.id, entityType, ids],
          );
        } else {
          await client.query(
            'UPDATE portfolio_records SET deleted_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND entity_type = $2 AND deleted_at IS NULL',
            [user.id, entityType],
          );
        }
      }

      const nextRevision = currentRevision + 1;
      await client.query('UPDATE portfolio_revisions SET revision = $2, updated_at = NOW() WHERE user_id = $1', [user.id, nextRevision]);
      await client.query(
        `INSERT INTO sync_audit_log (id, user_id, revision, action, previous_record_count, next_record_count, device_id)
         VALUES ($1, $2, $3, 'sync', $4, $5, $6)`,
        [randomUUID(), user.id, nextRevision, previousCount, nextCount, body.meta?.deviceId || null],
      );
      return { revision: nextRevision };
    });

    if ('conflict' in result) return Response.json({ error: '云端数据版本已变化，请先重新加载', revision: result.revision }, { status: 409 });
    if ('emptyRejected' in result) return Response.json({ error: '已阻止空数据覆盖现有云端记录', revision: result.revision }, { status: 409 });
    return Response.json({ ok: true, revision: result.revision });
  } catch (error) {
    console.error('Portfolio sync failed:', error);
    return Response.json({ error: '保存数据失败，本地数据仍保留' }, { status: 503 });
  }
}
