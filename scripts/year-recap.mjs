/**
 * The Year in review, written down once a year: on 20 December from
 * .github/workflows/year-recap.yml, or by hand.
 *
 * Everything from 1 January to today, read exactly as the pages read each
 * month (src/lib/yearRecap.js, through monthPosition), turned into a few
 * sentences the same grounded way the weekly recap is (facts with fixed
 * numbers, phrased by a model through scripts/llm.mjs, every sentence
 * checked by src/lib/recapReview.js), stored in year_recaps (058), and
 * announced with one push to the devices that turned reminders on.
 *
 * If no model answers -- every key out of credit or invalid -- the figures
 * and the computed sentences are stored anyway and the run is not a
 * failure. scripts/lib/yearRecapJob.mjs has the work and its tests.
 *
 *   node scripts/year-recap.mjs
 *   YEAR_RECAP_DRY_RUN=true node scripts/year-recap.mjs    read and draft, write nothing
 *   YEAR_RECAP_TODAY=2026-12-20 ...                         recap as of another day
 *   RECAP_VERBOSE=1 ...                                     print the sentences (the log is public)
 */

import { createClient } from '@supabase/supabase-js'
import { ymdAtOffset, isYmd } from '../src/lib/dayMath.js'
import { callModel, hasAnyProvider, LLM_CONFIG } from './llm.mjs'
import { draftYearRecap } from './lib/yearRecapJob.mjs'
import { pushToOwner } from './lib/push.mjs'
import { resolveOwnerUserId } from './lib/ownerId.mjs'
import { recordRun } from './lib/recordRun.mjs'

const JOB = 'year-recap'
const RUN_STARTED_AT = new Date()
const LAGOS_OFFSET_MINUTES = 60

const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env
const missingVars = [
  ['SUPABASE_URL', SUPABASE_URL],
  ['SUPABASE_SERVICE_KEY', SUPABASE_SERVICE_KEY],
]
  .filter(([, value]) => !value)
  .map(([name]) => name)
if (missingVars.length > 0) {
  console.error(`Missing required environment variables: ${missingVars.join(', ')}`)
  process.exit(1)
}

const truthy = (v) => v === '1' || v === 'true'
const DRY_RUN = truthy(process.env.YEAR_RECAP_DRY_RUN)
const VERBOSE = truthy(process.env.RECAP_VERBOSE)
const TODAY = isYmd(process.env.YEAR_RECAP_TODAY) ? process.env.YEAR_RECAP_TODAY : ymdAtOffset(new Date().toISOString(), LAGOS_OFFSET_MINUTES)

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY)
let OWNER_USER_ID = process.env.OWNER_USER_ID

async function main() {
  OWNER_USER_ID = await resolveOwnerUserId(supabase, OWNER_USER_ID)
  if (!hasAnyProvider()) {
    // Not a failure for this job: the year is stored in computed sentences.
    console.log(`   no LLM provider configured (ollama: ${LLM_CONFIG.ollama.configured}, nvidia: ${LLM_CONFIG.nvidia.configured}, claude: ${LLM_CONFIG.claude.configured})`)
  }
  const out = await draftYearRecap({
    supabase,
    ownerId: OWNER_USER_ID,
    today: TODAY,
    callModel: hasAnyProvider() ? callModel : async () => null,
    push: pushToOwner,
    dryRun: DRY_RUN,
    verbose: VERBOSE,
  })
  const pushed = out.push?.skipped ? `push skipped (${out.push.skipped})` : `push sent to ${out.push?.sent ?? 0}${out.push?.failed ? `, ${out.push.failed} failed` : ''}`
  const summary = `${out.year} to ${out.through}: ${out.sentences} sentence(s), ${out.model ? `phrased by ${out.model}` : 'computed (no model answered)'}; ${pushed}`
  console.log(summary)
  return summary
}

main()
  .then((summary) => (DRY_RUN ? null : recordRun(supabase, { job: JOB, userId: OWNER_USER_ID, startedAt: RUN_STARTED_AT, ok: true, summary })))
  .catch(async (err) => {
    console.error('Year recap failed:', err?.message || err)
    if (!DRY_RUN && OWNER_USER_ID) {
      await recordRun(supabase, { job: JOB, userId: OWNER_USER_ID, startedAt: RUN_STARTED_AT, ok: false, summary: err?.message || String(err) })
    }
    process.exit(1)
  })
