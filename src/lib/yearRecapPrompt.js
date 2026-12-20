/**
 * What the Year in review's scheduled recap asks a model, and what it may
 * say. The weekly recap's rule (src/lib/recapPrompt.js) applied to a year:
 * the model gets facts it did not compute, each with the closed set of
 * numbers a sentence about it may mention, and src/lib/recapReview.js
 * throws away any sentence that cites a fact that does not exist or states
 * a number its fact does not have.
 *
 * Every fact's own `text` is already a finished sentence, so a run where
 * no model answers still has something true to store and show
 * (plainSentences). Those sentences pass the same review a model's must;
 * the tests hold them to it.
 *
 * Whole naira throughout: a year's figures are read, not reconciled, and
 * "₦618,000" is what a person says.
 */
import { formatNairaWhole } from './formatters.js'
import { monthName } from './dayMath.js'

/** A year has more to say than a week, and still fits on a card. */
export const YEAR_MAX_SENTENCES = 12

/** Categories worth a sentence of their own. */
export const MAX_YEAR_CATEGORY_FACTS = 3

export const YEAR_RECAP_SYSTEM_PROMPT = `You are turning already-computed facts about one person's spending over a year into a short, warm, honest year in review.

You will be given a list of facts. Each has a key and a line of text stating it, with every number already worked out.

Return JSON: {"sentences": [{"sentence": "...", "cites": "..."}]}

Rules, in order of importance:

1. Every sentence MUST set "cites" to exactly one fact key, copied EXACTLY as given.

2. Every number your sentence mentions MUST be one already given for the fact you cited, written with the same digits (dates and the year included). Do not compute a new number, round differently, or add a figure that was not given to you.

3. At most one sentence per fact. Keep each under 200 characters.

4. Write like a friend looking back on the year with them: plain, short sentences, no report language, no advice, no blame.

5. The "flat" fact is a joke about how many flats the spending would have bought. Keep it light, keep the word "roughly" or "about", and never make it the first sentence.

6. No emoji, no exclamation marks.

If nothing in the facts is worth a sentence, return {"sentences": []}.`

const whole = (n) => Math.round(Number(n) || 0)
const money = (n) => formatNairaWhole(whole(n))
const dayOf = (ymd) => Number(String(ymd).slice(8, 10))

/** "a, b and c". */
function listOf(items) {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

/**
 * Citable facts from yearRecap()'s result, the flat last.
 * @param {ReturnType<import('./yearRecap.js').yearRecap>} recap
 * @returns {Array<{key: string, numbers: number[], text: string}>}
 */
export function buildYearFacts(recap) {
  if (!recap || !(recap.monthsWithData > 0)) return []
  const year = recap.year
  const throughDay = dayOf(recap.through)
  // The dates every sentence may name: 1 January, the last day, the year.
  const common = [1, throughDay, year]
  const facts = []
  const add = (key, numbers, text) => facts.push({ key, numbers: [...numbers, ...common], text })

  add('spent', [whole(recap.spent)], `From 1 January to ${throughDay} ${monthName(recap.through)} ${year} you spent ${money(recap.spent)}.`)

  if (recap.income > 0) {
    const gap = Math.abs(whole(recap.net))
    const text =
      gap === 0
        ? `${money(recap.income)} came in, the same as went out.`
        : `${money(recap.income)} came in, ${money(gap)} ${recap.net > 0 ? 'more' : 'less'} than went out.`
    add('income', [whole(recap.income), gap], text)
  }

  if (recap.perDay && recap.perDay.amount > 0) {
    const from = recap.perDay.from
    add('perDay', [whole(recap.perDay.amount), dayOf(from)], `About ${money(recap.perDay.amount)} a day since ${dayOf(from)} ${monthName(from)}.`)
  }

  for (const c of (recap.topCategories || []).slice(0, MAX_YEAR_CATEGORY_FACTS)) {
    if (!(c.total > 0)) continue
    const pct = Math.round(c.share * 100)
    add(`category:${c.category}`, [whole(c.total), pct], `${c.category} took ${money(c.total)}, ${pct}% of the year's spending.`)
  }

  if (recap.biggest) {
    const b = recap.biggest
    add('biggest', [whole(b.amount), dayOf(b.date)], `The biggest single expense was ${money(b.amount)} on ${b.category}, on ${dayOf(b.date)} ${monthName(b.date)}.`)
  }

  if (recap.priciestMonth) {
    add('priciestMonth', [whole(recap.priciestMonth.spent)], `${recap.priciestMonth.label} cost the most: ${money(recap.priciestMonth.spent)}.`)
  }
  if (recap.calmestMonth) {
    add('calmestMonth', [whole(recap.calmestMonth.spent)], `${recap.calmestMonth.label} was the calmest full month: ${money(recap.calmestMonth.spent)}.`)
  }

  const empty = (recap.months || []).filter((m) => !m.hasData).map((m) => m.label)
  if (empty.length > 0) {
    const lead = empty.length === 1 ? '1 month has no records' : `${empty.length} months have no records`
    add('noData', [empty.length], `${lead}: ${listOf(empty)}.`)
  }

  const flat = recap.savedItAll
  if (flat) {
    const figure = flat.flats ?? flat.percent
    add('flat', [figure, flat.price].filter((n) => n != null), `If you had saved it all: ${flat.text}. Roughly.`)
  }

  return facts
}

/** The facts as the sentences stored when no model answers. */
export function plainSentences(facts = []) {
  return (facts || []).map((f) => ({ sentence: f.text, cites: f.key }))
}

/** The user prompt. */
export function buildYearPrompt(facts = []) {
  const lines = ['FACTS', '']
  if (!facts || facts.length === 0) lines.push('(none — nothing was recorded this year)')
  else for (const f of facts) lines.push(`- ${f.key}: ${f.text}`)
  lines.push('', 'Cite by copying a key exactly as written above.')
  return lines.join('\n')
}

/**
 * The figures stored beside the sentences (058 `figures`): the numbers, not
 * the rows. The biggest expense keeps its amount, category and date; its
 * payee and narration stay in the ledger.
 */
export function yearFigures(recap) {
  if (!recap) return {}
  const month = (m) => (m ? { month: m.month, spent: m.spent } : null)
  return {
    year: recap.year,
    from: recap.from,
    through: recap.through,
    spent: recap.spent,
    income: recap.income,
    net: recap.net,
    movedAside: recap.movedAside,
    refundsNetted: recap.refundsNetted,
    months: (recap.months || []).map((m) => ({ month: m.month, hasData: m.hasData, spent: m.spent, income: m.income })),
    topCategories: (recap.topCategories || []).map(({ category, total, share }) => ({ category, total, share })),
    biggest: recap.biggest ? { amount: recap.biggest.amount, category: recap.biggest.category, date: recap.biggest.date } : null,
    priciestMonth: month(recap.priciestMonth),
    calmestMonth: month(recap.calmestMonth),
    transactionCount: recap.transactionCount,
    expenseCount: recap.expenseCount,
    perDay: recap.perDay,
    flatPrice: recap.savedItAll?.price ?? null,
  }
}

/** The notification: the total, what came in, and where to look. */
export function yearPush(recap) {
  const throughDay = dayOf(recap.through)
  const came = recap.income > 0 ? `; ${money(recap.income)} came in` : ''
  return {
    title: `Your ${recap.year} in review`,
    body: `${money(recap.spent)} spent from 1 January to ${throughDay} ${monthName(recap.through)}${came}. The months, the categories and one rough flat are on Daily HQ.`,
    url: '/',
  }
}
