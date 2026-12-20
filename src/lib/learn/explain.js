/**
 * Learn: ask the providers in order for an explanation that validates.
 *
 * Per provider: one call, and one retry when the answer does not validate
 * (the same rule as the Diet functions). An error, a timeout or a refusal
 * moves straight to the next provider: retrying a 401 or a dead endpoint
 * only spends the time budget. No new call starts once the budget is
 * spent, so the edge function answers well inside its limit.
 *
 * Pure apart from the providers it is given.
 */

import { EXPLANATION_SCHEMA, LEARN_SYSTEM, buildLearnPrompt, validateExplanation } from './explanation.js'

export const EXPLAIN_BUDGET_MS = 45_000

/**
 * @param {object} args
 * @param {string} args.topic
 * @param {Array<{name: string, model: string, ask: Function}>} args.providers
 * @param {() => number} [args.now]
 * @param {number} [args.budgetMs]
 */
export async function explainTopic({ topic, providers, now = Date.now, budgetMs = EXPLAIN_BUDGET_MS }) {
  if (!providers?.length) {
    return { ok: false, reason: 'No model is set up: add NVIDIA_API_KEY (or ANTHROPIC_API_KEY) to the function secrets.' }
  }
  const started = now()
  const user = buildLearnPrompt(topic)
  const failures = []
  let attempts = 0
  for (const provider of providers) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (now() - started >= budgetMs) {
        failures.push('out of time')
        return { ok: false, reason: `Could not write an explanation: ${failures.join('; ')}`.slice(0, 400), failures }
      }
      attempts++
      let reply
      try {
        reply = await provider.ask({ system: LEARN_SYSTEM, user, schema: EXPLANATION_SCHEMA })
      } catch (err) {
        reply = { ok: false, status: 'error', reason: `${provider.name}: ${err?.message || err}` }
      }
      if (!reply?.ok) {
        failures.push(reply?.reason || `${provider.name} failed`)
        if (reply?.status === 'invalid' && attempt === 1) continue
        break
      }
      const checked = validateExplanation(reply.text)
      if (checked.ok) return { ok: true, explanation: checked.value, provider: provider.name, model: provider.model, attempts }
      failures.push(`${provider.name}: ${checked.reasons.slice(0, 2).join(', ')}`)
    }
  }
  return { ok: false, reason: `Could not write an explanation: ${failures.join('; ')}`.slice(0, 400), failures }
}
