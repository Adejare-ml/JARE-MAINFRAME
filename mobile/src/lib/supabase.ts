import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { probeSchema, pendingMigrations, behindText } from '@jare/core/schema.js'
import { createSecureStoreAdapter } from './secureStorage'

export const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL || ''
export const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || ''
export const BROKER_URL = (process.env.EXPO_PUBLIC_BROKER_URL || '').replace(/\/$/, '')

export const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY)

let client: SupabaseClient | null = null

export function getSupabase(): SupabaseClient {
  if (!client) {
    const url = SUPABASE_URL || 'https://placeholder.supabase.co'
    const key = SUPABASE_ANON_KEY || 'placeholder-anon-key'
    client = createClient(url, key, {
      auth: {
        storage: createSecureStoreAdapter(),
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
      },
    })
  }
  return client
}

export async function runStartupSchemaProbe(): Promise<{
  missingColumns: string[]
  pending: string[]
  banner: string | null
}> {
  if (!isSupabaseConfigured) {
    return { missingColumns: [], pending: [], banner: null }
  }
  try {
    const missingColumns = await probeSchema(getSupabase())
    const pending = pendingMigrations()
    return {
      missingColumns,
      pending,
      banner: behindText(pending),
    }
  } catch {
    return { missingColumns: [], pending: [], banner: null }
  }
}
