import { describe, it, expect, vi } from 'vitest'
import { isRetryableError, withRetry, holdClientId, RETRY_DELAYS_MS } from '../src/lib/diet/retry.js'

/**
 * Logging a saved or typed meal on bad signal: a few quiet retries with one
 * client id, so a retry after a reply that was lost finds the meal the first
 * try logged (log_diet_meal answers "duplicate") instead of logging it twice.
 */

describe('isRetryableError: only failures of the connection are retried', () => {
  it('a fetch that never got an answer (what supabase-js returns for it)', () => {
    expect(isRetryableError({ message: 'TypeError: Failed to fetch', code: '', status: 0 })).toBe(true)
    expect(isRetryableError({ message: 'TypeError: Load failed', code: '' })).toBe(true)
    expect(isRetryableError({ message: 'FetchError: NetworkError when attempting to fetch resource.' })).toBe(true)
    expect(isRetryableError(new TypeError('Failed to fetch'))).toBe(true)
  })
  it('a gateway that gave up', () => {
    for (const status of [502, 503, 504, 520, 522]) expect(isRetryableError({ message: 'x', status })).toBe(true)
  })
  it('never an answer from the database', () => {
    expect(isRetryableError({ message: 'a meal needs at least one item', code: 'P0001', status: 400 })).toBe(false)
    expect(isRetryableError({ message: 'duplicate key value', code: '23505', status: 409 })).toBe(false)
    expect(isRetryableError({ message: 'permission denied', code: '42501', status: 403 })).toBe(false)
    expect(isRetryableError({ message: 'JWT expired', code: 'PGRST301', status: 401 })).toBe(false)
  })
  it('nothing is not retryable', () => {
    expect(isRetryableError(null)).toBe(false)
    expect(isRetryableError(new Error('This saved meal names foods that no longer exist'))).toBe(false)
  })
})

describe('withRetry', () => {
  const offline = Object.assign(new Error('TypeError: Failed to fetch'), { status: 0 })
  const sleep = () => Promise.resolve()

  it('returns the first success', async () => {
    const fn = vi.fn(async () => 'ok')
    expect(await withRetry(fn, { sleep })).toBe('ok')
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('tries again after a dropped connection, and says so before each retry', async () => {
    const fn = vi.fn().mockRejectedValueOnce(offline).mockResolvedValueOnce('ok')
    const onRetry = vi.fn()
    expect(await withRetry(fn, { sleep, onRetry })).toBe('ok')
    expect(fn).toHaveBeenCalledTimes(2)
    expect(onRetry).toHaveBeenCalledWith({ attempt: 2, of: RETRY_DELAYS_MS.length + 1, error: offline })
  })

  it('is bounded: three tries, then the last error', async () => {
    const fn = vi.fn(async () => {
      throw offline
    })
    await expect(withRetry(fn, { sleep })).rejects.toBe(offline)
    expect(fn).toHaveBeenCalledTimes(3)
    expect(RETRY_DELAYS_MS.length).toBe(2)
  })

  it('waits between tries, longer each time', async () => {
    const waits = []
    const fn = vi.fn(async () => {
      throw offline
    })
    await expect(withRetry(fn, { sleep: (ms) => (waits.push(ms), Promise.resolve()) })).rejects.toBe(offline)
    expect(waits).toEqual(RETRY_DELAYS_MS)
    expect(waits[1]).toBeGreaterThan(waits[0])
  })

  it('does not retry an answer the server gave', async () => {
    const refused = { message: 'a meal needs at least one item', code: 'P0001', status: 400 }
    const fn = vi.fn(async () => {
      throw refused
    })
    await expect(withRetry(fn, { sleep })).rejects.toBe(refused)
    expect(fn).toHaveBeenCalledTimes(1)
  })
})

describe('holdClientId: one id per attempt', () => {
  let n = 0
  const mint = () => `id-${++n}`

  it('mints one for a first attempt', () => {
    n = 0
    expect(holdClientId(null, 'a', mint)).toEqual({ id: 'id-1', fingerprint: 'a' })
  })
  it('reuses it when the same meal is tried again', () => {
    n = 0
    const first = holdClientId(null, 'a', mint)
    expect(holdClientId(first, 'a', mint)).toBe(first)
  })
  it('mints a new one once the meal changed', () => {
    n = 0
    const first = holdClientId(null, 'a', mint)
    expect(holdClientId(first, 'b', mint)).toEqual({ id: 'id-2', fingerprint: 'b' })
  })
})
