/**
 * Learn: the two models that can write an explanation, as plain fetch calls
 * with the fetch passed in, so tests run without a network and the learn
 * edge function (Deno) and Node share one copy.
 *
 * Claude Haiku first (the owner's choice: Claude answers and builds the
 * course), with the schema as a structured-output format; its thinking
 * shares max_tokens with the answer, so the floor is 4,000 as in
 * scripts/lib/models.mjs. NVIDIA second, as the fallback when the Anthropic
 * key is missing or refused: Nemotron 3.5 thinks by default and spends the
 * whole budget doing it, so thinking is switched off the way scripts/llm.mjs
 * does (chat_template_kwargs.enable_thinking).
 *
 * Every call answers {ok: true, text} or {ok: false, status, reason}; it
 * never throws for an HTTP error, so explainTopic decides what is next.
 */

export const DEFAULT_MODELS = Object.freeze({
  claude: 'claude-haiku-5-5',
  nvidia: 'nvidia/nemotron-3.5-lightning-30b-a3b',
})

const NVIDIA_BASE = 'https://integrate.api.nvidia.com/v1'
const MIN_CLAUDE_TOKENS = 4000

async function timed(fetchFn, timeoutMs, url, init) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    return await fetchFn(url, { ...init, signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
  }
}

function failure(label, err, timeoutMs) {
  const reason = err?.name === 'AbortError' ? `${label} timed out after ${Math.round(timeoutMs / 1000)}s` : `${label}: ${String(err?.message || err).slice(0, 160)}`
  return { ok: false, status: 'error', reason }
}

export function nvidiaProvider({ fetch: fetchFn, apiKey, baseUrl = NVIDIA_BASE, model = DEFAULT_MODELS.nvidia, timeoutMs = 25_000 }) {
  return {
    name: 'nvidia',
    model,
    async ask({ system, user }) {
      try {
        const res = await timed(fetchFn, timeoutMs, `${baseUrl.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model,
            temperature: 0.3,
            max_tokens: 3000,
            response_format: { type: 'json_object' },
            chat_template_kwargs: { enable_thinking: false },
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
          }),
        })
        if (!res.ok) return { ok: false, status: 'error', reason: `NVIDIA ${res.status}: ${(await res.text()).slice(0, 160)}` }
        const choice = (await res.json())?.choices?.[0]
        if (choice?.finish_reason === 'length') return { ok: false, status: 'invalid', reason: 'NVIDIA: the answer was cut off at the token limit' }
        return { ok: true, text: String(choice?.message?.content ?? '') }
      } catch (err) {
        return failure('NVIDIA', err, timeoutMs)
      }
    },
  }
}

export function claudeProvider({ fetch: fetchFn, apiKey, model = DEFAULT_MODELS.claude, timeoutMs = 30_000 }) {
  return {
    name: 'claude',
    model,
    async ask({ system, user, schema }) {
      try {
        const res = await timed(fetchFn, timeoutMs, 'https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({
            model,
            max_tokens: MIN_CLAUDE_TOKENS,
            system,
            messages: [{ role: 'user', content: user }],
            output_config: { effort: 'low', ...(schema ? { format: { type: 'json_schema', schema } } : {}) },
          }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return { ok: false, status: 'error', reason: `Claude ${res.status}: ${data?.error?.message || 'no detail'}`.slice(0, 200) }
        if (data.stop_reason === 'refusal') return { ok: false, status: 'refused', reason: 'Claude declined' }
        if (data.stop_reason === 'max_tokens') return { ok: false, status: 'invalid', reason: 'Claude: the answer was cut off at the token limit' }
        return { ok: true, text: (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('') }
      } catch (err) {
        return failure('Claude', err, timeoutMs)
      }
    },
  }
}

const present = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '')

/**
 * The configured providers, in the order they are tried. `env` reads a
 * secret (Deno.env.get in the edge function).
 */
export function learnProviders(env, fetchFn) {
  const out = []
  const an = present(env('ANTHROPIC_API_KEY'))
  if (an) out.push(claudeProvider({ fetch: fetchFn, apiKey: an, model: present(env('LEARN_CLAUDE_MODEL')) || DEFAULT_MODELS.claude }))
  const nv = present(env('NVIDIA_API_KEY'))
  if (nv) {
    out.push(nvidiaProvider({ fetch: fetchFn, apiKey: nv, baseUrl: present(env('NVIDIA_BASE_URL')) || NVIDIA_BASE, model: present(env('LEARN_NVIDIA_MODEL')) || DEFAULT_MODELS.nvidia }))
  }
  return out
}
