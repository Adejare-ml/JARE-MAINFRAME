/**
 * Learn: what the page says when a search fails, always with a next step.
 *
 * `name` and `status` come from supabase-js's functions.invoke error
 * (FunctionsHttpError carries the Response; FunctionsFetchError and
 * FunctionsRelayError mean the request never got an answer). `reason` is the
 * function's own {ok: false, reason}. Pure.
 */
export function failureText(failure) {
  const { name, status, reason } = failure || {}
  if (typeof reason === 'string' && reason.trim()) {
    const r = reason.trim().replace(/\.$/, '')
    // A reason about the topic already says what to do; a model or service
    // failure is usually gone a minute later.
    return /^(type a topic|keep the topic)/i.test(r) ? `${r}.` : `${r}. Try again in a minute.`
  }
  if (name === 'FunctionsHttpError') {
    if (status === 404) return 'The learn function is not deployed yet. Run "Deploy Diet Functions" once on GitHub (Actions tab), then try again.'
    if (status === 401) return 'Your sign-in has expired. Sign out and in again, then try again.'
    if (status === 403) return 'The learn function answers the owner account only.'
    return `The learn function failed (HTTP ${status ?? 'error'}). Try again in a minute.`
  }
  if (name === 'FunctionsFetchError' || name === 'FunctionsRelayError') {
    return 'Could not reach the server. Check your connection and try again.'
  }
  return 'Something went wrong. Try again in a minute.'
}
