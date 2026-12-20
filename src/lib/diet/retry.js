/**
 * Diet: logging on bad signal.
 *
 * A saved-meal tap or a typed meal goes to log_diet_meal (048, replaced in
 * 051), which is idempotent by client id: the insert is
 * `on conflict (user_id, client_id) do nothing`, and a second call with the
 * same id returns the first row with `inserted: false`. So a write whose
 * reply was lost can be sent again safely, as long as it is sent with the
 * SAME id. Until Dec 2026 logMeal minted a fresh crypto.randomUUID() on each
 * call, so the owner's second tap after "Not logged" could log the meal
 * twice. Now the caller holds one id per attempt (holdClientId) and logMeal
 * retries a dropped connection a few times with it (withRetry).
 *
 * No offline queue: the council (Dec 2026) chose retries with a visible
 * pending state over a persisted outbox, which risks replaying writes.
 *
 * Pure: no Supabase, no timers of its own (sleep is injectable), so it
 * loads under plain Node (CI checks it).
 */

/** Waits before the second and third tries. Three tries in all, about 5.5 s. */
export const RETRY_DELAYS_MS = Object.freeze([1500, 4000])

const GATEWAY = new Set([408, 425, 429, 502, 503, 504, 520, 521, 522, 523, 524])
const NETWORK = /failed to fetch|load failed|networkerror|network request failed|network error|fetcherror|err_network|err_internet_disconnected|econnreset|etimedout|timed out|timeout|aborted/i
// A Postgres SQLSTATE (P0001, 23505, 42501...): the database answered.
const SQLSTATE = /^[0-9A-Z]{5}$/

/**
 * Whether a failed write is worth sending again: the connection failed or a
 * gateway gave up, so the server may never have seen it. An answer from
 * the database (a raised exception, a constraint, a permission) is not.
 */
export function isRetryableError(err) {
  if (!err || typeof err !== 'object') return false
  const status = Number(err.status ?? err.context?.status)
  if (GATEWAY.has(status)) return true
  const code = typeof err.code === 'string' ? err.code : ''
  if (SQLSTATE.test(code) || code.startsWith('PGRST')) return false
  if (Number.isFinite(status) && status >= 400) return false
  if (err.name === 'TypeError' || err.name === 'AbortError' || err.name === 'TimeoutError') return true
  return NETWORK.test(String(err.message || ''))
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Run `fn(attempt)` until it succeeds, retrying only retryable errors, at
 * most `delays.length + 1` times. `onRetry({attempt, of, error})` is called
 * before each retry, for a visible "trying again" state.
 */
export async function withRetry(fn, { delays = RETRY_DELAYS_MS, isRetryable = isRetryableError, onRetry, sleep = defaultSleep } = {}) {
  const of = delays.length + 1
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt)
    } catch (error) {
      if (attempt >= of || !isRetryable(error)) throw error
      onRetry?.({ attempt: attempt + 1, of, error })
      await sleep(delays[attempt - 1])
    }
  }
}

/**
 * One client id per attempt. `held` is what the caller kept from the last
 * try ({id, fingerprint} or null); `fingerprint` describes the meal being
 * logged now. The same meal tried again keeps its id, so a retry cannot
 * double-log; a changed meal is a new attempt and gets a new id, so an edit
 * is never swallowed as a "duplicate" of what was tried before.
 */
export function holdClientId(held, fingerprint, mint) {
  if (held && held.id && held.fingerprint === fingerprint) return held
  return { id: mint(), fingerprint }
}
