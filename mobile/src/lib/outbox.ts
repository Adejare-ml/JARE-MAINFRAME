/**
 * Durable offline-first SQLite write outbox & conflict-safe sync engine.
 * Every mutation receives a deterministic UUID v4 client_id (`id`) and a
 * monotonic `seq` so retries never create duplicate ledger rows or meals.
 */

export type OutboxOpType =
  | 'rpc:log_manual_transaction'
  | 'rpc:log_wallet_transfer'
  | 'rpc:correct_transaction'
  | 'rpc:log_diet_meal'
  | 'rpc:apply_pantry_updates'
  | 'table:weight_logs'
  | 'table:goals_toggle'
  | 'table:projects_toggle'
  | 'table:repairs_status'
  | 'table:mobile_telemetry_events'
  | 'edge:ingest-mobile-alert'
  | 'photo:meal_upload'

export type OutboxStatus = 'pending' | 'inflight' | 'failed_perm' | 'synced'

export interface OutboxRow {
  id: string
  seq: number
  op_type: OutboxOpType
  payload_json: string
  local_blob_uri: string | null
  status: OutboxStatus
  retry_count: number
  next_retry_at: number
  last_error: string | null
  created_at: number
}

export interface OutboxStore {
  nextSeq: () => Promise<number>
  insertRow: (row: OutboxRow) => Promise<void>
  listPending: (nowMs: number) => Promise<OutboxRow[]>
  listAll: () => Promise<OutboxRow[]>
  markInflight: (id: string) => Promise<void>
  markSynced: (id: string) => Promise<void>
  markRetry: (id: string, retryCount: number, nextRetryAt: number, lastError: string, permanent?: boolean) => Promise<void>
  pruneSynced: (olderThanMs: number) => Promise<number>
  resetStaleInflight?: () => Promise<number>
}

export function createUuid(): string {
  const bytes = new Uint8Array(16)
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function computeBackoffMs(retryCount: number, baseMs = 2000, maxMs = 300_000): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, retryCount - 1)))
  return Math.round(exp)
}

export function createMemoryOutboxStore(): OutboxStore {
  let seqCounter = 0
  const rows = new Map<string, OutboxRow>()

  return {
    async nextSeq() {
      seqCounter += 1
      return seqCounter
    },
    async insertRow(row) {
      rows.set(row.id, { ...row })
    },
    async listPending(nowMs) {
      return [...rows.values()]
        .filter((r) => r.status === 'pending' && r.next_retry_at <= nowMs)
        .sort((a, b) => a.seq - b.seq)
    },
    async listAll() {
      return [...rows.values()].sort((a, b) => b.seq - a.seq)
    },
    async markInflight(id) {
      const row = rows.get(id)
      if (row) row.status = 'inflight'
    },
    async markSynced(id) {
      const row = rows.get(id)
      if (row) row.status = 'synced'
    },
    async markRetry(id, retryCount, nextRetryAt, lastError, permanent = false) {
      const row = rows.get(id)
      if (!row) return
      row.retry_count = retryCount
      row.next_retry_at = nextRetryAt
      row.last_error = lastError
      row.status = permanent ? 'failed_perm' : 'pending'
    },
    async pruneSynced(olderThanMs) {
      let removed = 0
      for (const [id, row] of rows.entries()) {
        if (row.status === 'synced' && row.created_at < olderThanMs) {
          rows.delete(id)
          removed += 1
        }
      }
      return removed
    },
    async resetStaleInflight() {
      let reset = 0
      for (const row of rows.values()) {
        if (row.status === 'inflight') {
          row.status = 'pending'
          reset += 1
        }
      }
      return reset
    },
  }
}

export class OutboxManager {
  private store: OutboxStore
  private now: () => number
  private maxRetries: number
  private flushPromise: Promise<{ processed: number; synced: number; retried: number; permanentFailures: number }> | null = null

  constructor(store: OutboxStore, { now = () => Date.now(), maxRetries = 8 } = {}) {
    this.store = store
    this.now = now
    this.maxRetries = maxRetries
  }

  async recoverInflight(): Promise<number> {
    if (typeof this.store.resetStaleInflight === 'function') {
      return this.store.resetStaleInflight()
    }
    return 0
  }

  async enqueue(
    opType: OutboxOpType,
    payload: Record<string, unknown>,
    { id = createUuid(), localBlobUri = null }: { id?: string; localBlobUri?: string | null } = {},
  ): Promise<OutboxRow> {
    const seq = await this.store.nextSeq()
    const row: OutboxRow = {
      id,
      seq,
      op_type: opType,
      payload_json: JSON.stringify(payload),
      local_blob_uri: localBlobUri,
      status: 'pending',
      retry_count: 0,
      next_retry_at: 0,
      last_error: null,
      created_at: this.now(),
    }
    await this.store.insertRow(row)
    return row
  }

  async listAll(): Promise<OutboxRow[]> {
    return this.store.listAll()
  }

  async flush(
    executor: (row: OutboxRow, payload: Record<string, unknown>) => Promise<{ ok: boolean; permanent?: boolean; error?: string }>,
  ): Promise<{ processed: number; synced: number; retried: number; permanentFailures: number }> {
    if (this.flushPromise) return this.flushPromise
    this.flushPromise = this.runFlush(executor).finally(() => {
      this.flushPromise = null
    })
    return this.flushPromise
  }

  private async runFlush(
    executor: (row: OutboxRow, payload: Record<string, unknown>) => Promise<{ ok: boolean; permanent?: boolean; error?: string }>,
  ): Promise<{ processed: number; synced: number; retried: number; permanentFailures: number }> {
    const pending = await this.store.listPending(this.now())
    let synced = 0
    let retried = 0
    let permanentFailures = 0

    for (const row of pending) {
      await this.store.markInflight(row.id)
      let payload: Record<string, unknown>
      try {
        payload = JSON.parse(row.payload_json)
      } catch (err) {
        await this.store.markRetry(row.id, row.retry_count + 1, this.now(), `Malformed payload: ${(err as Error).message}`, true)
        permanentFailures += 1
        continue
      }

      try {
        const res = await executor(row, payload)
        if (res.ok) {
          await this.store.markSynced(row.id)
          synced += 1
        } else {
          const nextCount = row.retry_count + 1
          const isPerm = Boolean(res.permanent) || nextCount >= this.maxRetries
          const nextAt = isPerm ? this.now() : this.now() + computeBackoffMs(nextCount)
          await this.store.markRetry(row.id, nextCount, nextAt, (res.error || 'Sync failed').slice(0, 300), isPerm)
          if (isPerm) permanentFailures += 1
          else retried += 1
        }
      } catch (err) {
        const nextCount = row.retry_count + 1
        const isPerm = nextCount >= this.maxRetries
        const nextAt = isPerm ? this.now() : this.now() + computeBackoffMs(nextCount)
        await this.store.markRetry(row.id, nextCount, nextAt, ((err as Error)?.message || 'Network error').slice(0, 300), isPerm)
        if (isPerm) permanentFailures += 1
        else retried += 1
      }
    }

    return {
      processed: pending.length,
      synced,
      retried,
      permanentFailures,
    }
  }
}
