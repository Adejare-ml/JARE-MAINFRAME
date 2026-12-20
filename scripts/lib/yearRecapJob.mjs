/**
 * The Year in review's scheduled work, with everything outside it passed
 * in (the database client, the model, the push), so tests/yearRecapJob.test.js
 * can run it whole. scripts/year-recap.mjs supplies the real ones.
 *
 * The owner's rule for this job: a model not answering is not a failure.
 * The figures and the computed sentences (each one already true, and
 * passed through the same review a model's must pass) are stored either
 * way, and the push goes out either way. What does fail the run is the
 * ledger or the table being unreadable or unwritable: then there is no
 * year to show.
 */
import { yearRecap, recapPeriod } from '../../src/lib/yearRecap.js'
import { loadYearInputs } from '../../src/lib/yearData.js'
import { buildYearFacts, buildYearPrompt, plainSentences, yearFigures, yearPush, YEAR_RECAP_SYSTEM_PROMPT, YEAR_MAX_SENTENCES } from '../../src/lib/yearRecapPrompt.js'
import { reviewRecap } from '../../src/lib/recapReview.js'

/** A dozen sentences, with room for a model that thinks before answering. */
export const YEAR_RECAP_MAX_TOKENS = 1200

/**
 * @param {object} deps
 * @param {object} deps.supabase - service-role client
 * @param {string} deps.ownerId
 * @param {string} deps.today - local (Lagos) YYYY-MM-DD
 * @param {(prompt: string, options: object) => Promise<{data: object, provider: string}|null>} deps.callModel
 * @param {(supabase: object, ownerId: string, payload: object) => Promise<object>} deps.push
 * @param {boolean} [deps.dryRun]
 * @param {boolean} [deps.verbose] - print sentences (they carry the owner's figures; the Actions log is public)
 * @param {(line: string) => void} [deps.log]
 * @param {(line: string) => void} [deps.warn]
 */
export async function draftYearRecap({ supabase, ownerId, today, callModel, push, dryRun = false, verbose = false, log = console.log, warn = console.warn }) {
  const period = recapPeriod(today)
  if (!period) throw new Error(`cannot read today's date: ${today}`)
  const { year, through } = period
  log(`Year in review for ${year}, 1 January to ${through}${dryRun ? ' (dry run)' : ''}`)

  const inputs = await loadYearInputs(supabase, { year, through, ownerId })
  if (inputs.truncated) warn(`   the ledger read stopped at its page cap; rows before ${inputs.coveredFrom} are not counted`)
  const recap = yearRecap({ wallets: inputs.wallets, rows: inputs.rows, year, through })
  const facts = buildYearFacts(recap)
  log(`   ${inputs.rows.length} row(s) read, ${recap.monthsWithData} month(s) with data, ${facts.length} fact(s)`)

  let sentences = []
  let model = null
  let rejected = 0
  if (facts.length > 0) {
    let answer = null
    try {
      answer = await callModel(buildYearPrompt(facts), { system: YEAR_RECAP_SYSTEM_PROMPT, maxTokens: YEAR_RECAP_MAX_TOKENS, label: 'year-recap' })
    } catch (err) {
      warn(`   the model call failed: ${err?.message || err}`)
    }
    if (answer) {
      const review = reviewRecap(answer.data?.sentences, facts, { maxSentences: YEAR_MAX_SENTENCES })
      rejected = review.rejected.length
      for (const { item, reason } of review.rejected) {
        log(verbose ? `   rejected "${item.sentence ?? '(no sentence)'}": ${reason}` : `   rejected, cites "${item.cites ?? '(nothing)'}": ${reason}`)
      }
      if (review.accepted.length > 0) {
        sentences = review.accepted
        model = answer.provider
      }
    } else {
      log('   no model answered; storing the computed sentences')
    }
    if (sentences.length === 0) sentences = plainSentences(facts)
  }
  log(`   ${sentences.length} sentence(s), ${model ? `phrased by ${model}` : 'computed'}`)
  if (verbose) for (const s of sentences) log(`   ${s.sentence}`)

  let pushed = { skipped: 'dry run' }
  if (!dryRun) {
    const { error } = await supabase.from('year_recaps').upsert(
      {
        user_id: ownerId,
        year,
        through,
        figures: yearFigures(recap),
        sentences,
        model,
        drafted_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,year' },
    )
    if (error) throw new Error(`could not store the recap in year_recaps (058 applied?): ${error.message || error}`)

    if (facts.length === 0) {
      pushed = { skipped: 'nothing recorded this year' }
    } else {
      try {
        pushed = await push(supabase, ownerId, yearPush(recap))
      } catch (err) {
        warn(`   the push failed: ${err?.message || err}`)
        pushed = { sent: 0, gone: 0, failed: 1 }
      }
    }
  }

  return { ok: true, year, through, facts: facts.length, sentences: sentences.length, model, rejected, push: pushed }
}
