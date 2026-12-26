/**
 * JARE-MAINFRAME Cloudflare Worker Broker.
 *
 * Thin zero-trust edge gateway bridging the React Native mobile app and iOS
 * Shortcuts to GitHub Actions (control plane) and Supabase Edge Functions
 * without embedding privileged secrets (GITHUB_TOKEN, SUPABASE_SERVICE_ROLE_KEY)
 * inside the mobile APK/IPA.
 */

export const ALLOWED_WORKFLOWS = new Set([
  'remind.yml',
  'backup.yml',
  'migrate.yml',
  'verify-repo.yml',
  'diet-ollama.yml',
  'diet-checkin.yml',
  'plan-month.yml',
  'weekly-recap.yml',
  'year-recap.yml',
])

const ALLOWED_INPUT_KEYS = {
  'remind.yml': new Set(['dry_run']),
  'backup.yml': new Set([]),
  'migrate.yml': new Set(['dry_run', 'baseline']),
  'verify-repo.yml': new Set([]),
  'diet-ollama.yml': new Set([]),
  'diet-checkin.yml': new Set([]),
  'plan-month.yml': new Set([]),
  'weekly-recap.yml': new Set([]),
  'year-recap.yml': new Set([]),
}

export function buildCorsHeaders(requestOrigin, env) {
  const allowedOrigin = env.ALLOWED_ORIGIN || 'https://jare-mainframe.pages.dev'
  // Native mobile HTTP requests carry no Origin header; browsers on unknown origins get pinned out.
  const originValue = !requestOrigin || requestOrigin === allowedOrigin ? allowedOrigin : allowedOrigin
  return {
    'Access-Control-Allow-Origin': originValue,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Jare-Shortcut-Secret',
    Vary: 'Origin',
  }
}

export function jsonResponse(body, status = 200, corsHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
    },
  })
}

export function sanitizeWorkflowInputs(workflowFile, rawInputs) {
  if (!rawInputs || typeof rawInputs !== 'object' || Array.isArray(rawInputs)) return {}
  const allowedKeys = ALLOWED_INPUT_KEYS[workflowFile] || new Set()
  const out = {}
  for (const key of Object.keys(rawInputs)) {
    if (allowedKeys.has(key)) {
      out[key] = String(rawInputs[key]).slice(0, 64)
    }
  }
  return out
}

export async function hmacSha256Hex(secret, message) {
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

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * Verify caller Supabase JWT via GoTrue `/auth/v1/user` and check `jare_owner` pin.
 */
export async function verifyOwnerJwt(authHeader, env, fetchImpl = fetch) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, reason: 'missing Bearer token' }
  }
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
    return { ok: false, status: 500, reason: 'broker Supabase configuration missing' }
  }

  const userRes = await fetchImpl(`${env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1/user`, {
    headers: {
      Authorization: authHeader,
      apikey: env.SUPABASE_ANON_KEY,
    },
  })
  if (!userRes.ok) {
    return { ok: false, status: 401, reason: 'invalid or expired Supabase session' }
  }
  const user = await userRes.json()
  if (!user?.id) return { ok: false, status: 401, reason: 'unauthenticated session' }

  if (env.SUPABASE_SERVICE_ROLE_KEY) {
    const ownerRes = await fetchImpl(
      `${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/jare_owner?select=user_id&limit=1`,
      {
        headers: {
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        },
      },
    )
    if (!ownerRes.ok) return { ok: false, status: 500, reason: 'owner verification failed' }
    const rows = await ownerRes.json()
    const pinnedId = Array.isArray(rows) ? rows[0]?.user_id : null
    if (!pinnedId || pinnedId !== user.id) {
      return { ok: false, status: 403, reason: 'owner only' }
    }
  } else if (env.OWNER_USER_ID && env.OWNER_USER_ID !== user.id) {
    return { ok: false, status: 403, reason: 'owner only' }
  }

  return { ok: true, userId: user.id }
}

export function createWorkerHandler({ fetchImpl = fetch } = {}) {
  return {
    async fetch(request, env = {}) {
      const requestOrigin = request.headers.get('Origin')
      const allowedOrigin = env.ALLOWED_ORIGIN || 'https://jare-mainframe.pages.dev'
      const cors = buildCorsHeaders(requestOrigin, env)

      if (request.method === 'OPTIONS') {
        return new Response('ok', { status: 204, headers: cors })
      }
      if (requestOrigin && requestOrigin !== allowedOrigin) {
        return jsonResponse({ ok: false, reason: 'origin not allowed' }, 403, cors)
      }

      const url = new URL(request.url)
      if (request.method === 'GET' && url.pathname === '/health') {
        return jsonResponse({ ok: true, service: 'jare-mobile-broker', allowlistedWorkflows: [...ALLOWED_WORKFLOWS] }, 200, cors)
      }

      // Path 1: iOS Shortcuts background SMS webhook (signed forward to ingest-mobile-alert)
      if (request.method === 'POST' && url.pathname === '/webhooks/ios-shortcut') {
        const expectedSecret = env.IOS_SHORTCUT_SHARED_SECRET
        const suppliedSecret = request.headers.get('X-Jare-Shortcut-Secret') || ''
        if (!expectedSecret || !constantTimeEqual(suppliedSecret, expectedSecret)) {
          return jsonResponse({ ok: false, reason: 'invalid shortcut secret' }, 401, cors)
        }
        const rawBody = await request.text()
        if (!env.SUPABASE_URL || !env.IOS_SHORTCUT_WEBHOOK_SECRET) {
          return jsonResponse({ ok: false, reason: 'shortcut forwarding not configured' }, 500, cors)
        }
        const ts = String(Math.floor(Date.now() / 1000))
        const sig = `sha256=${await hmacSha256Hex(env.IOS_SHORTCUT_WEBHOOK_SECRET, `${ts}.${rawBody}`)}`
        const forwardRes = await fetchImpl(
          `${env.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/ingest-mobile-alert`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Jare-Webhook-Timestamp': ts,
              'X-Jare-Webhook-Signature': sig,
            },
            body: rawBody,
          },
        )
        const payload = await forwardRes.json().catch(() => ({ ok: false, reason: 'upstream non-json' }))
        return jsonResponse(payload, forwardRes.status, cors)
      }

      // Authenticated owner routes below
      const auth = await verifyOwnerJwt(request.headers.get('Authorization'), env, fetchImpl)
      if (!auth.ok) {
        return jsonResponse({ ok: false, reason: auth.reason }, auth.status, cors)
      }

      const repo = env.GITHUB_REPO || 'Adejare-ml/JARE-MAINFRAME'
      if (!env.GITHUB_TOKEN) {
        return jsonResponse({ ok: false, reason: 'GITHUB_TOKEN not configured on broker' }, 503, cors)
      }
      const ghHeaders = {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'jare-mobile-broker/1.0',
      }

      if (request.method === 'GET' && url.pathname === '/api/github/status') {
        const [runsRes, issuesRes] = await Promise.all([
          fetchImpl(`https://api.github.com/repos/${repo}/actions/runs?per_page=20`, { headers: ghHeaders }),
          fetchImpl(`https://api.github.com/repos/${repo}/issues?labels=sync-failure&state=open&per_page=10`, { headers: ghHeaders }),
        ])
        if (!runsRes.ok) {
          return jsonResponse({ ok: false, reason: `GitHub actions API HTTP ${runsRes.status}` }, 502, cors)
        }
        const runsJson = await runsRes.json()
        const issuesJson = issuesRes.ok ? await issuesRes.json() : []
        const runs = (runsJson.workflow_runs || []).map((r) => ({
          id: r.id,
          name: r.name,
          path: r.path,
          status: r.status,
          conclusion: r.conclusion,
          created_at: r.created_at,
          updated_at: r.updated_at,
          html_url: r.html_url,
        }))
        const issues = (Array.isArray(issuesJson) ? issuesJson : []).map((i) => ({
          number: i.number,
          title: i.title,
          created_at: i.created_at,
          html_url: i.html_url,
        }))
        return jsonResponse({ ok: true, repo, runs, issues }, 200, cors)
      }

      const dispatchMatch = url.pathname.match(/^\/api\/github\/dispatch\/([a-zA-Z0-9._-]+)$/)
      if (request.method === 'POST' && dispatchMatch) {
        const workflowFile = dispatchMatch[1]
        if (!ALLOWED_WORKFLOWS.has(workflowFile)) {
          return jsonResponse({ ok: false, reason: `workflow ${workflowFile} is not in the mobile dispatch allowlist` }, 403, cors)
        }
        const body = await request.json().catch(() => ({}))
        const inputs = sanitizeWorkflowInputs(workflowFile, body?.inputs)
        const dispatchRes = await fetchImpl(
          `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`,
          {
            method: 'POST',
            headers: ghHeaders,
            body: JSON.stringify({ ref: 'main', inputs }),
          },
        )
        if (!dispatchRes.ok && dispatchRes.status !== 204) {
          return jsonResponse({ ok: false, reason: `GitHub dispatch HTTP ${dispatchRes.status}` }, 502, cors)
        }
        return jsonResponse({ ok: true, workflow: workflowFile, inputs, dispatched: true }, 200, cors)
      }

      return jsonResponse({ ok: false, reason: 'not found' }, 404, cors)
    },
  }
}

export default createWorkerHandler()
