/**
 * Learn: the browser's calls, in one place. Kept out of src/lib/learn/,
 * which is pure and loads under plain Node; this imports the Supabase client.
 */

import { supabase } from '../../lib/supabase'
import { hasColumn } from '../../lib/schema'
import { LEARN_COLUMNS, resultFromRow } from '../../lib/learn/cache'
import { failureText } from '../../lib/learn/errors'

/** Ask the learn function. Resolves the result; rejects with words the page can show. */
export async function askLearn(topic, { refresh = false } = {}) {
  let data
  let error
  try {
    ;({ data, error } = await supabase.functions.invoke('learn', { body: { topic, refresh } }))
  } catch (err) {
    throw new Error(failureText({ name: err?.name }))
  }
  if (error) throw new Error(failureText({ name: error.name, status: error.context?.status }))
  if (!data?.ok) throw new Error(failureText({ reason: data?.reason }))
  return data
}

/**
 * The most recent topics, newest first, as results the page can open
 * without a call. Before migration 059 there is no table: an empty list,
 * not an error (src/lib/schema.js).
 */
export async function loadRecent(limit = 8) {
  if (!hasColumn('learning_topics.topic_key')) return []
  const { data, error } = await supabase.from('learning_topics').select(LEARN_COLUMNS).order('created_at', { ascending: false }).limit(limit)
  if (error) throw error
  return (data || []).map((row) => ({ id: row.id, result: resultFromRow(row) })).filter((r) => r.result)
}
