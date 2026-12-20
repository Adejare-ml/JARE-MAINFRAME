import { describe, it, expect } from 'vitest'
import { nvidiaProvider, claudeProvider, learnProviders, DEFAULT_MODELS } from '../src/lib/learn/providers.js'
import { explainTopic } from '../src/lib/learn/explain.js'
import { EXPLANATION_SCHEMA } from '../src/lib/learn/explanation.js'
import { GOOD } from './fixtures/learn.js'

/** A fetch that records each request and answers from a list. */
function fakeFetch(replies) {
  const calls = []
  const fn = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null })
    const next = replies.shift()
    if (next instanceof Error) throw next
    return { ok: next.status < 400, status: next.status, json: async () => next.body, text: async () => JSON.stringify(next.body) }
  }
  return { fn, calls }
}

describe('nvidiaProvider', () => {
  it('asks Nemotron with thinking off and JSON out, and returns the text', async () => {
    const { fn, calls } = fakeFetch([{ status: 200, body: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(GOOD) } }] } }])
    const p = nvidiaProvider({ fetch: fn, apiKey: 'nv-key' })
    expect(p.name).toBe('nvidia')
    expect(p.model).toBe('nvidia/nemotron-3.5-lightning-30b-a3b')
    const r = await p.ask({ system: 'S', user: 'U', schema: EXPLANATION_SCHEMA })
    expect(r).toEqual({ ok: true, text: JSON.stringify(GOOD) })
    expect(calls[0].url).toBe('https://integrate.api.nvidia.com/v1/chat/completions')
    expect(calls[0].init.headers.Authorization).toBe('Bearer nv-key')
    expect(calls[0].body.chat_template_kwargs).toEqual({ enable_thinking: false })
    expect(calls[0].body.response_format).toEqual({ type: 'json_object' })
    expect(calls[0].body.messages).toEqual([{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }])
  })

  it('names an HTTP error, a cut-off answer and a timeout', async () => {
    const bad = fakeFetch([{ status: 401, body: { error: 'no' } }])
    expect(await nvidiaProvider({ fetch: bad.fn, apiKey: 'k' }).ask({ system: 's', user: 'u' })).toEqual({ ok: false, status: 'error', reason: expect.stringMatching(/^NVIDIA 401/) })
    const cut = fakeFetch([{ status: 200, body: { choices: [{ finish_reason: 'length', message: { content: '{' } }] } }])
    expect(await nvidiaProvider({ fetch: cut.fn, apiKey: 'k' }).ask({ system: 's', user: 'u' })).toEqual({ ok: false, status: 'invalid', reason: expect.stringMatching(/cut off/) })
    const abort = fakeFetch([Object.assign(new Error('aborted'), { name: 'AbortError' })])
    expect((await nvidiaProvider({ fetch: abort.fn, apiKey: 'k', timeoutMs: 5000 }).ask({ system: 's', user: 'u' })).reason).toMatch(/timed out after 5s/)
  })
})

describe('claudeProvider', () => {
  it('asks Haiku with the schema as structured output', async () => {
    const { fn, calls } = fakeFetch([{ status: 200, body: { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"a":1}' }] } }])
    const p = claudeProvider({ fetch: fn, apiKey: 'sk' })
    expect(p.model).toBe('claude-haiku-5-5')
    expect(await p.ask({ system: 'S', user: 'U', schema: EXPLANATION_SCHEMA })).toEqual({ ok: true, text: '{"a":1}' })
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/messages')
    expect(calls[0].init.headers['x-api-key']).toBe('sk')
    expect(calls[0].body.output_config.format).toEqual({ type: 'json_schema', schema: EXPLANATION_SCHEMA })
    expect(calls[0].body.max_tokens).toBeGreaterThanOrEqual(4000)
  })

  it('reports a 401 and a refusal plainly', async () => {
    const denied = fakeFetch([{ status: 401, body: { error: { message: 'invalid x-api-key' } } }])
    expect((await claudeProvider({ fetch: denied.fn, apiKey: 'sk' }).ask({ system: 's', user: 'u' })).reason).toBe('Claude 401: invalid x-api-key')
    const refused = fakeFetch([{ status: 200, body: { stop_reason: 'refusal', content: [] } }])
    expect(await claudeProvider({ fetch: refused.fn, apiKey: 'sk' }).ask({ system: 's', user: 'u' })).toEqual({ ok: false, status: 'refused', reason: 'Claude declined' })
  })
})

describe('learnProviders', () => {
  it('puts Claude Haiku first and NVIDIA second, and skips a provider with no key', () => {
    const env = { NVIDIA_API_KEY: 'n', ANTHROPIC_API_KEY: 'a', LEARN_NVIDIA_MODEL: 'x/y' }
    expect(learnProviders((k) => env[k], () => {}).map((p) => [p.name, p.model])).toEqual([['claude', 'claude-haiku-5-5'], ['nvidia', 'x/y']])
    expect(DEFAULT_MODELS.claude).toBe('claude-haiku-5-5')
    expect(learnProviders((k) => ({ ANTHROPIC_API_KEY: 'a' })[k], () => {}).map((p) => p.name)).toEqual(['claude'])
    expect(learnProviders((k) => ({ NVIDIA_API_KEY: 'n' })[k], () => {}).map((p) => p.name)).toEqual(['nvidia'])
    expect(learnProviders(() => '  ', () => {})).toEqual([])
  })
})

/** A provider whose answers come from a list. */
function scripted(name, answers) {
  const calls = []
  return {
    calls,
    provider: {
      name,
      model: `${name}-model`,
      ask: async (args) => {
        calls.push(args)
        const next = answers.shift()
        if (next instanceof Error) throw next
        return next
      },
    },
  }
}
const good = { ok: true, text: JSON.stringify(GOOD) }
const junk = { ok: true, text: '{"title": "only a title"}' }

describe('explainTopic', () => {
  it('uses the first provider when it answers well, and never calls the second', async () => {
    const cl = scripted('claude', [good])
    const nv = scripted('nvidia', [good])
    const r = await explainTopic({ topic: 'attention', providers: [cl.provider, nv.provider] })
    expect(r).toMatchObject({ ok: true, provider: 'claude', model: 'claude-model', attempts: 1 })
    expect(r.explanation.title).toBe(GOOD.title)
    expect(nv.calls).toHaveLength(0)
    expect(cl.calls[0].user).toMatch(/<topic>\nattention\n<\/topic>/)
    expect(cl.calls[0].schema).toBe(EXPLANATION_SCHEMA)
  })

  it('retries once on an answer that does not validate', async () => {
    const cl = scripted('claude', [junk, good])
    const r = await explainTopic({ topic: 'attention', providers: [cl.provider] })
    expect(r).toMatchObject({ ok: true, provider: 'claude', attempts: 2 })
  })

  it('falls back to NVIDIA after two bad Claude answers, or at once on an error', async () => {
    const cl = scripted('claude', [junk, junk])
    const nv = scripted('nvidia', [good])
    expect(await explainTopic({ topic: 't1', providers: [cl.provider, nv.provider] })).toMatchObject({ ok: true, provider: 'nvidia', attempts: 3 })

    const down = scripted('claude', [{ ok: false, status: 'error', reason: 'Claude 401: invalid x-api-key' }])
    const nv2 = scripted('nvidia', [good])
    expect(await explainTopic({ topic: 't2', providers: [down.provider, nv2.provider] })).toMatchObject({ ok: true, provider: 'nvidia', attempts: 2 })
    expect(down.calls).toHaveLength(1)

    const thrown = scripted('claude', [new Error('socket hang up')])
    const nv3 = scripted('nvidia', [good])
    expect((await explainTopic({ topic: 't3', providers: [thrown.provider, nv3.provider] })).provider).toBe('nvidia')
  })

  it('says why when every provider fails', async () => {
    const cl = scripted('claude', [{ ok: false, status: 'error', reason: 'Claude 401: invalid x-api-key' }])
    const nv = scripted('nvidia', [{ ok: false, status: 'error', reason: 'NVIDIA 401: unauthorized' }])
    const r = await explainTopic({ topic: 't', providers: [cl.provider, nv.provider] })
    expect(r.ok).toBe(false)
    expect(r.reason).toMatch(/Claude 401: invalid x-api-key/)
    expect(r.reason).toMatch(/NVIDIA 401/)
  })

  it('says so when no model key is set', async () => {
    const r = await explainTopic({ topic: 't', providers: [] })
    expect(r).toEqual({ ok: false, reason: expect.stringMatching(/ANTHROPIC_API_KEY/) })
    expect(r.reason.indexOf('ANTHROPIC_API_KEY')).toBeLessThan(r.reason.indexOf('NVIDIA_API_KEY'))
  })

  it('stops starting new calls once the time budget is spent', async () => {
    let t = 0
    const nv = scripted('nvidia', [junk, good])
    nv.provider.ask = async (args) => {
      nv.calls.push(args)
      t += 30_000
      return junk
    }
    const cl = scripted('claude', [good])
    const r = await explainTopic({ topic: 't', providers: [nv.provider, cl.provider], now: () => t, budgetMs: 45_000 })
    expect(r.ok).toBe(false)
    expect(r.reason).toMatch(/out of time/)
    expect(nv.calls).toHaveLength(2)
    expect(cl.calls).toHaveLength(0)
  })
})
