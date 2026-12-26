import { Platform } from 'react-native'
import { BROKER_URL, SUPABASE_ANON_KEY, SUPABASE_URL, getSupabase, isSupabaseConfigured } from './supabase'
import { createUuid, type OutboxRow } from './outbox'

async function getAccessToken(): Promise<string | null> {
  if (!isSupabaseConfigured) return null
  const { data } = await getSupabase().auth.getSession()
  return data?.session?.access_token ?? null
}

async function callEdgeFunction<T = Record<string, unknown>>(
  slug: string,
  payload?: Record<string, unknown>,
  method: 'GET' | 'POST' = 'POST',
): Promise<{ ok: boolean; status: number; data?: T; reason?: string }> {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return { ok: false, status: 0, reason: 'Supabase env vars are not configured' }
  }
  const token = await getAccessToken()
  if (!token) return { ok: false, status: 401, reason: 'not signed in' }

  const res = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/functions/v1/${slug}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: SUPABASE_ANON_KEY,
      'Content-Type': 'application/json',
    },
    body: method === 'POST' ? JSON.stringify(payload || {}) : undefined,
  })
  const data = (await res.json().catch(() => ({}))) as T & { ok?: boolean; reason?: string }
  return {
    ok: res.ok && data?.ok !== false,
    status: res.status,
    data,
    reason: data?.reason,
  }
}

export async function callDietParse(text: string, localTime?: string) {
  return callEdgeFunction('diet-parse', { text, localTime }, 'POST')
}

export async function callDietPhoto(payload: Record<string, unknown>) {
  return callEdgeFunction('diet-photo', payload, 'POST')
}

export async function callDietCoach(payload: Record<string, unknown>) {
  return callEdgeFunction('diet-coach', payload, 'POST')
}

export async function callAnalyzeMeal(payload: {
  image?: string
  imageSmall?: string
  mime?: 'image/jpeg' | 'image/png' | 'image/webp'
  text?: string
  hint?: string
  mealType?: string
  localTime?: string
}) {
  return callEdgeFunction<{
    analysis?: {
      is_food: boolean
      meal_type: string | null
      items: Array<{
        name: string
        grams?: number | null
        calories: number
        protein_g?: number | null
        carbs_g?: number | null
        fat_g?: number | null
        confidence?: string
        note?: string | null
      }>
      total_calories: number
      advice?: string | null
    }
    provider?: string
    model?: string
    elapsedMs?: number
  }>('analyze-meal', payload as Record<string, unknown>, 'POST')
}

export async function callLearn(topic: string) {
  return callEdgeFunction('learn', { topic }, 'POST')
}

export async function callAskQuestion(question: string, context: Record<string, unknown>) {
  return callEdgeFunction('ask-question', { question, context }, 'POST')
}

export async function sendMobileAlert(text: string, sender = 'mobile') {
  return callEdgeFunction('ingest-mobile-alert', { text, sender }, 'POST')
}

export async function fetchGitHubSystemStatus(): Promise<{
  ok: boolean
  runs?: Array<{ id: number; name: string; status: string; conclusion: string | null; updated_at: string }>
  issues?: Array<{ number: number; title: string; html_url: string }>
  reason?: string
}> {
  if (!BROKER_URL) return { ok: false, reason: 'EXPO_PUBLIC_BROKER_URL is not configured' }
  const token = await getAccessToken()
  if (!token) return { ok: false, reason: 'not signed in' }
  const res = await fetch(`${BROKER_URL}/api/github/status`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return res.json().catch(() => ({ ok: false, reason: `HTTP ${res.status}` }))
}

export async function dispatchGitHubWorkflow(workflowFile: string, inputs: Record<string, string> = {}) {
  if (!BROKER_URL) return { ok: false, reason: 'EXPO_PUBLIC_BROKER_URL is not configured' }
  const token = await getAccessToken()
  if (!token) return { ok: false, reason: 'not signed in' }
  const res = await fetch(`${BROKER_URL}/api/github/dispatch/${encodeURIComponent(workflowFile)}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ inputs }),
  })
  return res.json().catch(() => ({ ok: false, reason: `HTTP ${res.status}` }))
}

export async function recordTelemetryEvent(kind: string, status: 'ok' | 'warn' | 'error' = 'ok', durationMs?: number, meta: Record<string, unknown> = {}) {
  if (!isSupabaseConfigured) return
  try {
    const supabase = getSupabase()
    await supabase.from('mobile_telemetry_events').insert({
      client_event_id: createUuid(),
      kind,
      status,
      duration_ms: typeof durationMs === 'number' ? Math.max(0, Math.round(durationMs)) : null,
      meta,
      platform: Platform.OS,
      app_version: '1.0.0',
    })
  } catch {
    // Telemetry is best-effort and must never surface errors to the user
  }
}

export async function executeOutboxRow(row: OutboxRow, payload: Record<string, unknown>): Promise<{ ok: boolean; permanent?: boolean; error?: string }> {
  if (!isSupabaseConfigured) {
    return { ok: false, error: 'Supabase not configured' }
  }
  const supabase = getSupabase()

  if (row.op_type === 'rpc:log_manual_transaction') {
    const { error } = await supabase.rpc('log_manual_transaction', {
      p_transaction_id: payload.p_transaction_id,
      p_wallet_id: payload.p_wallet_id,
      p_type: payload.p_type,
      p_amount: payload.p_amount,
      p_category: payload.p_category,
      p_note: payload.p_note ?? null,
      p_want_or_need: payload.p_want_or_need ?? null,
      p_date: payload.p_date ?? null,
      p_time: payload.p_time ?? null,
      p_debt_id: payload.p_debt_id ?? null,
    })
    return error ? { ok: false, error: error.message } : { ok: true }
  }

  if (row.op_type === 'rpc:log_wallet_transfer') {
    const { error } = await supabase.rpc('log_wallet_transfer', {
      p_transfer_id: payload.p_transfer_id,
      p_from_wallet: payload.p_from_wallet,
      p_to_wallet: payload.p_to_wallet,
      p_amount: payload.p_amount,
      p_debit_category: payload.p_debit_category,
      p_credit_category: payload.p_credit_category,
      p_note: payload.p_note ?? null,
      p_date: payload.p_date ?? null,
      p_time: payload.p_time ?? null,
    })
    return error ? { ok: false, error: error.message } : { ok: true }
  }

  if (row.op_type === 'rpc:correct_transaction') {
    const { error } = await supabase.rpc('correct_transaction', payload)
    return error ? { ok: false, error: error.message } : { ok: true }
  }

  if (row.op_type === 'rpc:log_diet_meal') {
    const { error } = await supabase.rpc('log_diet_meal', payload)
    return error ? { ok: false, error: error.message } : { ok: true }
  }

  if (row.op_type === 'rpc:apply_pantry_updates') {
    const { error } = await supabase.rpc('apply_pantry_updates', payload)
    return error ? { ok: false, error: error.message } : { ok: true }
  }

  if (row.op_type === 'table:weight_logs') {
    const { error } = await supabase.from('weight_logs').upsert(payload, { onConflict: 'user_id,logged_at' })
    return error ? { ok: false, error: error.message } : { ok: true }
  }

  if (row.op_type === 'table:goals_toggle') {
    const { error } = await supabase.from('goals').update({ completed: Boolean(payload.completed) }).eq('id', payload.id)
    return error ? { ok: false, error: error.message } : { ok: true }
  }

  if (row.op_type === 'table:projects_toggle') {
    const { error } = await supabase.from('milestones').update({ completed: Boolean(payload.completed) }).eq('id', payload.id)
    return error ? { ok: false, error: error.message } : { ok: true }
  }

  if (row.op_type === 'table:repairs_status') {
    const { error } = await supabase.from('repairs').update({ status: String(payload.status) }).eq('id', payload.id)
    return error ? { ok: false, error: error.message } : { ok: true }
  }

  if (row.op_type === 'edge:ingest-mobile-alert') {
    const res = await sendMobileAlert(String(payload.text || ''), String(payload.sender || 'mobile'))
    return res.ok ? { ok: true } : { ok: false, error: res.reason || `HTTP ${res.status}` }
  }

  return { ok: false, permanent: true, error: `Unsupported outbox operation: ${row.op_type}` }
}
