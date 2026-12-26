// Pure handler for mobile SMS / notification bank-alert ingestion.
//
// Accepts EITHER:
//   1. Owner Supabase JWT (`Authorization: Bearer <user_jwt>`) verified against
//      `jare_owner` (single-owner pin from migration 035), OR
//   2. Signed Cloudflare Worker HMAC (`X-Jare-Webhook-Signature: sha256=<hex>`
//      computed over `${timestamp}.${rawBody}` using IOS_SHORTCUT_WEBHOOK_SECRET,
//      paired with `X-Jare-Webhook-Timestamp` within +/- 5 minutes).
//
// Parses GTBank, OPay, or generic Nigerian bank alerts deterministically
// (reusing src/lib/parsers/gtbank.js & opay.js), computes an idempotent
// `SMS-<sha256>` transaction ID when the bank reference is missing, and invokes
// `ingest_alert_transaction` using the server-side admin client (preserving
// migration 044's revocation of `postgres`-only RPCs from anon/authenticated).

import { parseGTBankEmail } from '../../../src/lib/parsers/gtbank.js'
import { parseOpayEmail } from '../../../src/lib/parsers/opay.js'

export const SERVICE = 'ingest-mobile-alert'

// deno-lint-ignore no-explicit-any
type Client = any

export type Deps = {
  env: (name: string) => string | undefined
  userClient: (authHeader: string) => Client
  adminClient: () => Client
  now?: () => Date
}

function corsHeaders(origin: string) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-jare-webhook-signature, x-jare-webhook-timestamp',
    Vary: 'Origin',
  }
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

const LAGOS_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' })
const LAGOS_TIME = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })

/** Deterministic fallback parser for bank SMS/push formats outside GTB/OPay. */
export function parseGenericBankAlert(rawText: string, senderHint = '', now = new Date()) {
  const clean = String(rawText || '').replace(/\s+/g, ' ').trim()
  if (!clean) return null

  const amtMatch = clean.match(/(?:NGN|₦)\s*([\d,]+(?:\.\d{1,2})?)/i) || clean.match(/\bAmt[:\s]*([\d,]+(?:\.\d{1,2})?)/i)
  const amount = amtMatch ? parseFloat(amtMatch[1].replace(/,/g, '')) : 0
  if (!amount || !Number.isFinite(amount) || amount <= 0) return null

  const isCredit = /\b(cr|credit|credited|received|inflow|deposit)\b/i.test(clean) && !/\bdebit\b/i.test(clean)
  const type = isCredit ? 'credit' : 'debit'

  const balMatch = clean.match(/(?:avail(?:able)?\s*bal(?:ance)?|bal)[:\s]*(?:NGN|₦)?\s*([\d,]+(?:\.\d{1,2})?)/i)
  const available_balance = balMatch ? parseFloat(balMatch[1].replace(/,/g, '')) : null

  const hint = String(senderHint || '').toLowerCase()
  let source = 'mobile_sms'
  if (hint.includes('gtb') || /\bgtbank\b|\bgtworld\b/i.test(clean)) source = 'gtbank'
  else if (hint.includes('opay') || /\bopay\b/i.test(clean)) source = 'opay'
  else if (hint.includes('palmpay') || /\bpalmpay\b/i.test(clean)) source = 'palmpay'
  else if (hint.includes('stanbic') || /\bstanbic\b/i.test(clean)) source = 'stanbic'
  else if (hint.includes('zenith') || /\bzenith\b/i.test(clean)) source = 'zenith'
  else if (hint.includes('kuda') || /\bkuda\b/i.test(clean)) source = 'kuda'
  else if (hint) source = hint.replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'mobile_sms'

  return {
    type,
    amount,
    source,
    category: 'Uncategorized',
    description: clean.slice(0, 220),
    recipient: null,
    available_balance: Number.isFinite(available_balance) ? available_balance : null,
    transaction_date: LAGOS_DATE.format(now),
    transaction_time: LAGOS_TIME.format(now),
    transaction_id: null,
    confidence: 'LOW',
  }
}

export function parseMobileAlertText(rawText: string, senderHint = '', now = new Date()) {
  const lower = `${senderHint} ${rawText}`.toLowerCase()
  if (lower.includes('gtbank') || lower.includes('gtworld') || /DEBIT transaction|CREDIT transaction/i.test(rawText)) {
    const parsed = parseGTBankEmail(rawText)
    if (parsed && parsed.amount > 0) return parsed
  }
  if (lower.includes('opay') || /Transaction No\./i.test(rawText)) {
    const parsed = parseOpayEmail(rawText)
    if (parsed && parsed.amount > 0) return parsed
  }
  return parseGenericBankAlert(rawText, senderHint, now)
}

export function makeHandler(deps: Deps) {
  const origin = deps.env('ALLOWED_ORIGIN') || 'https://jare-mainframe.pages.dev'
  const cors = corsHeaders(origin)
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
    if (req.method === 'GET') return json({ ok: true, service: SERVICE })
    if (req.method !== 'POST') return json({ ok: false, reason: 'POST only' }, 405)

    const rawBody = await req.text()
    const webhookSecret = deps.env('IOS_SHORTCUT_WEBHOOK_SECRET')
    const sigHeader = req.headers.get('X-Jare-Webhook-Signature') || ''
    const tsHeader = req.headers.get('X-Jare-Webhook-Timestamp') || ''
    const authHeader = req.headers.get('Authorization')

    let authorized = false
    if (webhookSecret && sigHeader.startsWith('sha256=') && tsHeader) {
      const tsNum = Number(tsHeader)
      const nowSec = Math.floor((deps.now?.() ?? new Date()).getTime() / 1000)
      if (Number.isFinite(tsNum) && Math.abs(nowSec - tsNum) <= 300) {
        const expected = `sha256=${await hmacSha256Hex(webhookSecret, `${tsHeader}.${rawBody}`)}`
        authorized = constantTimeEqual(sigHeader.toLowerCase(), expected.toLowerCase())
      }
      if (!authorized) return json({ ok: false, reason: 'invalid webhook signature' }, 401)
    } else {
      if (!authHeader) return json({ ok: false, reason: 'missing Authorization header' }, 401)
      const user = deps.userClient(authHeader)
      const { data: userData, error: userError } = await user.auth.getUser()
      if (userError || !userData?.user) return json({ ok: false, reason: 'not signed in' }, 401)

      const { data: pinned } = await deps.adminClient().from('jare_owner').select('user_id').limit(1).maybeSingle()
      if (!pinned?.user_id || pinned.user_id !== userData.user.id) {
        return json({ ok: false, reason: 'this service answers its owner only' }, 403)
      }
      authorized = true
    }

    if (!authorized) return json({ ok: false, reason: 'unauthorized' }, 401)

    let body: Record<string, unknown>
    try {
      body = JSON.parse(rawBody)
    } catch {
      return json({ ok: false, reason: 'malformed JSON body' }, 400)
    }

    const text = typeof body?.text === 'string' ? body.text.trim() : ''
    const sender = typeof body?.sender === 'string' ? body.sender.trim() : ''
    const sourceOverride = typeof body?.source === 'string' ? body.source.trim().toLowerCase() : ''
    if (!text) return json({ ok: false, reason: 'alert text is required' })

    const now = deps.now?.() ?? new Date()
    const parsed = parseMobileAlertText(text, sender || sourceOverride, now)
    if (!parsed || !parsed.amount || parsed.amount <= 0) {
      return json({ ok: false, reason: 'could not extract a valid bank transaction amount from alert' })
    }

    const source = sourceOverride || parsed.source || 'mobile_sms'
    const digest = await sha256Hex(`${sender}|${parsed.transaction_date}|${parsed.amount}|${text.slice(0, 240)}`)
    const messageId = typeof body?.message_id === 'string' && body.message_id.trim()
      ? body.message_id.trim()
      : (parsed.transaction_id ? `SMS-${parsed.transaction_id}` : `SMS-${digest.slice(0, 24)}`)

    const admin = deps.adminClient()
    const { data, error } = await admin.rpc('ingest_alert_transaction', {
      p_source: source,
      p_transaction_id: messageId,
      p_type: parsed.type,
      p_amount: parsed.amount,
      p_date: parsed.transaction_date,
      p_time: parsed.transaction_time || null,
      p_description: parsed.description || null,
      p_recipient: parsed.recipient || null,
      p_category: parsed.category || 'Uncategorized',
      p_available_balance: parsed.available_balance,
      p_raw_excerpt: text.slice(0, 480),
      p_confidence: parsed.confidence || 'LOW',
    })

    if (error) {
      return json({ ok: false, reason: `ingest failed: ${error.message}`.slice(0, 300) })
    }

    // If ingest refused because no wallet matches the slug, also tag system='sms'
    if (data?.discovered === true) {
      await admin.rpc('note_discovered_account', {
        p_slug: source,
        p_sender: sender || null,
        p_label: sender || source,
        p_balance: parsed.available_balance,
        p_seen_on: parsed.transaction_date,
        p_message_id: messageId,
        p_system: 'sms',
      }).catch(() => null)
    }

    return json({
      ok: true,
      service: SERVICE,
      message_id: messageId,
      source,
      parsed: {
        type: parsed.type,
        amount: parsed.amount,
        category: parsed.category,
        confidence: parsed.confidence,
        transaction_date: parsed.transaction_date,
      },
      result: data,
    })
  }
}
