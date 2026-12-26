import { createClient } from '@supabase/supabase-js'
import { makeHandler } from './handler.ts'

const env = (name: string) => Deno.env.get(name)

Deno.serve(
  makeHandler({
    env,
    userClient: (authHeader) =>
      createClient(env('SUPABASE_URL')!, env('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: authHeader } },
      }),
    adminClient: () => createClient(env('SUPABASE_URL')!, env('SUPABASE_SERVICE_ROLE_KEY')!),
  }),
)
