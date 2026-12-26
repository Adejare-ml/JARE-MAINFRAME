import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkerHandler, ALLOWED_WORKFLOWS, sanitizeWorkflowInputs } from '../src/index.js'

const OWNER_ID = 'owner-uuid-123'

function fakeFetchFactory({ ownerId = OWNER_ID, calls = [] } = {}) {
  return async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers, body: init.body })
    const u = String(url)
    if (u.endsWith('/auth/v1/user')) {
      if (init.headers?.Authorization === 'Bearer valid-owner') {
        return new Response(JSON.stringify({ id: OWNER_ID }), { status: 200 })
      }
      if (init.headers?.Authorization === 'Bearer stray-user') {
        return new Response(JSON.stringify({ id: 'other-user' }), { status: 200 })
      }
      return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })
    }
    if (u.includes('/rest/v1/jare_owner')) {
      return new Response(JSON.stringify([{ user_id: ownerId }]), { status: 200 })
    }
    if (u.includes('/actions/runs')) {
      return new Response(JSON.stringify({ workflow_runs: [{ id: 1, name: 'CI', status: 'completed', conclusion: 'success' }] }), { status: 200 })
    }
    if (u.includes('/issues')) {
      return new Response(JSON.stringify([]), { status: 200 })
    }
    if (u.includes('/dispatches')) {
      return new Response(null, { status: 204 })
    }
    if (u.includes('/functions/v1/ingest-mobile-alert')) {
      return new Response(JSON.stringify({ ok: true, forwarded: true }), { status: 200 })
    }
    return new Response('not found', { status: 404 })
  }
}

const baseEnv = {
  ALLOWED_ORIGIN: 'https://jare-mainframe.pages.dev',
  SUPABASE_URL: 'https://demo.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  GITHUB_TOKEN: 'gh-pat',
  IOS_SHORTCUT_SHARED_SECRET: 'shortcut-secret',
  IOS_SHORTCUT_WEBHOOK_SECRET: 'hmac-secret',
}

describe('mobile-broker CORS & auth', () => {
  it('blocks untrusted web origins while permitting native requests without Origin', async () => {
    const worker = createWorkerHandler({ fetchImpl: fakeFetchFactory() })
    const bad = await worker.fetch(new Request('https://broker.example/health', {
      headers: { Origin: 'https://evil.example' },
    }), baseEnv)
    assert.equal(bad.status, 403)

    const nativeReq = await worker.fetch(new Request('https://broker.example/health'), baseEnv)
    assert.equal(nativeReq.status, 200)
    const body = await nativeReq.json()
    assert.equal(body.ok, true)
    assert.ok(body.allowlistedWorkflows.includes('remind.yml'))
  })

  it('rejects missing JWT and non-owner JWTs', async () => {
    const worker = createWorkerHandler({ fetchImpl: fakeFetchFactory() })
    const noJwt = await worker.fetch(new Request('https://broker.example/api/github/status'), baseEnv)
    assert.equal(noJwt.status, 401)

    const stray = await worker.fetch(new Request('https://broker.example/api/github/status', {
      headers: { Authorization: 'Bearer stray-user' },
    }), baseEnv)
    assert.equal(stray.status, 403)
  })
})

describe('mobile-broker workflow allowlist & dispatch', () => {
  it('blocks non-allowlisted workflow_dispatch and strips disallowed inputs', async () => {
    const calls = []
    const worker = createWorkerHandler({ fetchImpl: fakeFetchFactory({ calls }) })

    const blocked = await worker.fetch(new Request('https://broker.example/api/github/dispatch/delete-all.yml', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputs: { evil: '1' } }),
    }), baseEnv)
    assert.equal(blocked.status, 403)

    assert.ok(ALLOWED_WORKFLOWS.has('remind.yml'))
    assert.deepEqual(sanitizeWorkflowInputs('remind.yml', { dry_run: 'true', extra: 'drop' }), { dry_run: 'true' })

    const ok = await worker.fetch(new Request('https://broker.example/api/github/dispatch/remind.yml', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputs: { dry_run: 'true', injected: 'no' } }),
    }), baseEnv)
    assert.equal(ok.status, 200)
    const dispatchCall = calls.find((c) => c.url.includes('/dispatches'))
    assert.ok(dispatchCall)
    assert.deepEqual(JSON.parse(dispatchCall.body).inputs, { dry_run: 'true' })
  })
})

describe('mobile-broker iOS shortcut HMAC webhook', () => {
  it('rejects bad secret and forwards signed payload with HMAC header', async () => {
    const calls = []
    const worker = createWorkerHandler({ fetchImpl: fakeFetchFactory({ calls }) })

    const bad = await worker.fetch(new Request('https://broker.example/webhooks/ios-shortcut', {
      method: 'POST',
      headers: { 'X-Jare-Shortcut-Secret': 'wrong' },
      body: JSON.stringify({ text: 'NGN 5000' }),
    }), baseEnv)
    assert.equal(bad.status, 401)

    const good = await worker.fetch(new Request('https://broker.example/webhooks/ios-shortcut', {
      method: 'POST',
      headers: { 'X-Jare-Shortcut-Secret': 'shortcut-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Debit NGN 5000', sender: 'OPay' }),
    }), baseEnv)
    assert.equal(good.status, 200)
    const fwd = calls.find((c) => c.url.includes('ingest-mobile-alert'))
    assert.ok(fwd)
    assert.match(fwd.headers['X-Jare-Webhook-Signature'], /^sha256=[0-9a-f]{64}$/)
    assert.ok(Number(fwd.headers['X-Jare-Webhook-Timestamp']) > 0)
  })
})
