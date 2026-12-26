import { makeHandler, parseMobileAlertText } from './handler.ts'

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg)
}

function assertEquals(actual: unknown, expected: unknown, msg?: string) {
  if (actual !== expected) throw new Error(`${msg || 'Mismatch'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

const OWNER_ID = '11111111-1111-4111-8111-111111111111'

Deno.test('ingest-mobile-alert GET returns health status', async () => {
  const handler = makeHandler({
    env: () => undefined,
    userClient: () => ({}),
    adminClient: () => ({}),
  })
  const res = await handler(new Request('https://example.com', { method: 'GET' }))
  assertEquals(res.status, 200)
  const data = await res.json()
  assertEquals(data.ok, true)
  assertEquals(data.service, 'ingest-mobile-alert')
})

Deno.test('ingest-mobile-alert rejects missing auth and stray users', async () => {
  const handler = makeHandler({
    env: () => undefined,
    userClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'stray-user' } }, error: null }) } }),
    adminClient: () => ({
      from: () => ({ select: () => ({ limit: () => ({ maybeSingle: async () => ({ data: { user_id: OWNER_ID } }) }) }) }),
    }),
  })

  const noAuth = await handler(new Request('https://example.com', { method: 'POST', body: JSON.stringify({ text: 'NGN 500' }) }))
  assertEquals(noAuth.status, 401)

  const stray = await handler(new Request('https://example.com', {
    method: 'POST',
    headers: { Authorization: 'Bearer stray' },
    body: JSON.stringify({ text: 'Debit alert NGN 500' }),
  }))
  assertEquals(stray.status, 403)
})

Deno.test('ingest-mobile-alert parses GTBank SMS and calls ingest_alert_transaction', async () => {
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = []
  const handler = makeHandler({
    env: () => undefined,
    userClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: OWNER_ID } }, error: null }) } }),
    adminClient: () => ({
      from: () => ({ select: () => ({ limit: () => ({ maybeSingle: async () => ({ data: { user_id: OWNER_ID } }) }) }) }),
      rpc: async (fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args })
        return { data: { inserted: true, id: 'tx-1' }, error: null }
      },
    }),
  })

  const sample = `DEBIT transaction\nDescription : POS PURCHASE SHOPRITE\nAmount : NGN 12,500.00\nValue Date : 2026-12-26\nTime of Transaction : 2:15:00 PM\nAvailable Balance : NGN 85,000.00\nDocument Number : ABC12345`
  const res = await handler(new Request('https://example.com', {
    method: 'POST',
    headers: { Authorization: 'Bearer ok', 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: sample, sender: 'GTBank' }),
  }))
  assertEquals(res.status, 200)
  const payload = await res.json()
  assertEquals(payload.ok, true)
  assertEquals(payload.source, 'gtbank')
  assertEquals(payload.parsed.amount, 12500)
  assertEquals(rpcCalls.length, 1)
  assertEquals(rpcCalls[0].fn, 'ingest_alert_transaction')
  assertEquals(rpcCalls[0].args.p_transaction_id, 'SMS-ABC12345')
})

Deno.test('parseMobileAlertText handles generic Naira bank alert', () => {
  const parsed = parseMobileAlertText('Acct: **1234 Amt: NGN 4,200.00 CR NIP Transfer from Ada Bal: NGN 19,200.00', 'ZenithBank', new Date('2026-12-26T12:00:00Z'))
  assert(parsed !== null, 'should parse generic alert')
  assertEquals(parsed!.type, 'credit')
  assertEquals(parsed!.amount, 4200)
  assertEquals(parsed!.source, 'zenith')
})
