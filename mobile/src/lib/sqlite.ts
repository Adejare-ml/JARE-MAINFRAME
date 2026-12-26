import * as SQLite from 'expo-sqlite'
import { createMemoryOutboxStore, type OutboxRow, type OutboxStore } from './outbox'

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null
const memoryFallback = createMemoryOutboxStore()

export async function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync('jare_mainframe.db')
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS local_cache (
          cache_key   TEXT PRIMARY KEY,
          payload     TEXT NOT NULL,
          updated_at  INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sync_outbox (
          id             TEXT PRIMARY KEY,
          seq            INTEGER NOT NULL,
          op_type        TEXT NOT NULL,
          payload_json   TEXT NOT NULL,
          local_blob_uri TEXT,
          status         TEXT NOT NULL DEFAULT 'pending',
          retry_count    INTEGER NOT NULL DEFAULT 0,
          next_retry_at  INTEGER NOT NULL DEFAULT 0,
          last_error     TEXT,
          created_at     INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS kv_prefs (
          key   TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `)
      return db
    })()
  }
  return dbPromise
}

export async function cacheGet<T>(key: string): Promise<{ data: T; updatedAt: number } | null> {
  try {
    const db = await getDb()
    const row = await db.getFirstAsync<{ payload: string; updated_at: number }>(
      'SELECT payload, updated_at FROM local_cache WHERE cache_key = ?',
      [key],
    )
    if (!row) return null
    return { data: JSON.parse(row.payload) as T, updatedAt: row.updated_at }
  } catch {
    return null
  }
}

export async function cacheSet(key: string, data: unknown): Promise<void> {
  try {
    const db = await getDb()
    await db.runAsync(
      'INSERT OR REPLACE INTO local_cache (cache_key, payload, updated_at) VALUES (?, ?, ?)',
      [key, JSON.stringify(data), Date.now()],
    )
  } catch {
    // Non-fatal in preview/non-native environments
  }
}

export async function cacheRemove(key: string): Promise<void> {
  try {
    const db = await getDb()
    await db.runAsync('DELETE FROM local_cache WHERE cache_key = ?', [key])
  } catch {
    // Non-fatal in preview/non-native environments
  }
}

export async function prefGet(key: string): Promise<string | null> {
  try {
    const db = await getDb()
    const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM kv_prefs WHERE key = ?', [key])
    return row?.value ?? null
  } catch {
    return null
  }
}

export async function prefSet(key: string, value: string): Promise<void> {
  try {
    const db = await getDb()
    await db.runAsync('INSERT OR REPLACE INTO kv_prefs (key, value) VALUES (?, ?)', [key, value])
  } catch {
    // Non-fatal
  }
}

export function createSqliteOutboxStore(): OutboxStore {
  return {
    async nextSeq() {
      try {
        const db = await getDb()
        const row = await db.getFirstAsync<{ m: number | null }>('SELECT MAX(seq) AS m FROM sync_outbox')
        return (row?.m ?? 0) + 1
      } catch {
        return memoryFallback.nextSeq()
      }
    },
    async insertRow(row: OutboxRow) {
      try {
        const db = await getDb()
        await db.runAsync(
          `INSERT OR REPLACE INTO sync_outbox
            (id, seq, op_type, payload_json, local_blob_uri, status, retry_count, next_retry_at, last_error, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            row.id,
            row.seq,
            row.op_type,
            row.payload_json,
            row.local_blob_uri,
            row.status,
            row.retry_count,
            row.next_retry_at,
            row.last_error,
            row.created_at,
          ],
        )
      } catch {
        await memoryFallback.insertRow(row)
      }
    },
    async listPending(nowMs: number) {
      try {
        const db = await getDb()
        return db.getAllAsync<OutboxRow>(
          `SELECT * FROM sync_outbox WHERE status = 'pending' AND next_retry_at <= ? ORDER BY seq ASC`,
          [nowMs],
        )
      } catch {
        return memoryFallback.listPending(nowMs)
      }
    },
    async listAll() {
      try {
        const db = await getDb()
        return db.getAllAsync<OutboxRow>('SELECT * FROM sync_outbox ORDER BY seq DESC LIMIT 100')
      } catch {
        return memoryFallback.listAll()
      }
    },
    async markInflight(id: string) {
      try {
        const db = await getDb()
        await db.runAsync(`UPDATE sync_outbox SET status = 'inflight' WHERE id = ?`, [id])
      } catch {
        await memoryFallback.markInflight(id)
      }
    },
    async markSynced(id: string) {
      try {
        const db = await getDb()
        await db.runAsync(`UPDATE sync_outbox SET status = 'synced', last_error = NULL WHERE id = ?`, [id])
      } catch {
        await memoryFallback.markSynced(id)
      }
    },
    async markRetry(id: string, retryCount: number, nextRetryAt: number, lastError: string, permanent = false) {
      try {
        const db = await getDb()
        await db.runAsync(
          `UPDATE sync_outbox SET status = ?, retry_count = ?, next_retry_at = ?, last_error = ? WHERE id = ?`,
          [permanent ? 'failed_perm' : 'pending', retryCount, nextRetryAt, lastError, id],
        )
      } catch {
        await memoryFallback.markRetry(id, retryCount, nextRetryAt, lastError, permanent)
      }
    },
    async pruneSynced(olderThanMs: number) {
      try {
        const db = await getDb()
        const res = await db.runAsync(`DELETE FROM sync_outbox WHERE status = 'synced' AND created_at < ?`, [olderThanMs])
        return res.changes ?? 0
      } catch {
        return memoryFallback.pruneSynced(olderThanMs)
      }
    },
    async resetStaleInflight() {
      try {
        const db = await getDb()
        const res = await db.runAsync(`UPDATE sync_outbox SET status = 'pending' WHERE status = 'inflight'`)
        return res.changes ?? 0
      } catch {
        return memoryFallback.resetStaleInflight ? memoryFallback.resetStaleInflight() : 0
      }
    },
  }
}
