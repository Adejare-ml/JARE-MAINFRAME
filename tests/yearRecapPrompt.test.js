import { describe, it, expect } from 'vitest'
import {
  buildYearFacts,
  buildYearPrompt,
  plainSentences,
  yearFigures,
  yearPush,
  YEAR_RECAP_SYSTEM_PROMPT,
  YEAR_MAX_SENTENCES,
} from '../src/lib/yearRecapPrompt.js'
import { yearRecap } from '../src/lib/yearRecap.js'
import { reviewRecap } from '../src/lib/recapReview.js'
import { toPushPayload } from '../src/lib/reminders.js'
import { wallets, transactions, THROUGH, YEAR } from './fixtures/yearFixture.js'

const recap = yearRecap({ wallets, rows: transactions, year: YEAR, through: THROUGH })
const facts = buildYearFacts(recap)
const fact = (key) => facts.find((f) => f.key === key)

describe('YEAR_RECAP_SYSTEM_PROMPT', () => {
  it('demands exact citations, forbids new numbers, and keeps the flat a joke', () => {
    expect(YEAR_RECAP_SYSTEM_PROMPT).toMatch(/EXACTLY/)
    expect(YEAR_RECAP_SYSTEM_PROMPT).toMatch(/number/)
    expect(YEAR_RECAP_SYSTEM_PROMPT).toMatch(/flat/)
    expect(YEAR_RECAP_SYSTEM_PROMPT).toMatch(/emoji/)
  })
})

describe('buildYearFacts', () => {
  it('states the year to the day, in whole naira, with the dates as allowed numbers', () => {
    expect(fact('spent').text).toBe('From 1 January to 20 December 2026 you spent ₦618,000.')
    expect(fact('spent').numbers).toEqual(expect.arrayContaining([618000, 1, 20, 2026]))
  })

  it('says how income and spending compare, either way round', () => {
    expect(fact('income').text).toBe('₦1,200,000 came in, ₦582,000 more than went out.')
    expect(fact('income').numbers).toEqual(expect.arrayContaining([1200000, 582000]))
    const lean = yearRecap({ wallets, rows: transactions.filter((t) => t.id !== 'y22' && t.id !== 'y19' && t.id !== 'y9'), year: YEAR, through: THROUGH })
    expect(buildYearFacts(lean).find((f) => f.key === 'income').text).toBe('₦300,000 came in, ₦318,000 less than went out.')
  })

  it('names the top three categories with their share, the biggest expense, the months and the gaps', () => {
    expect(fact('category:Rent').text).toBe("Rent took ₦300,000, 49% of the year's spending.")
    expect(fact('category:Rent').numbers).toEqual(expect.arrayContaining([300000, 49]))
    expect(fact('category:Pharmacy')).toBeTruthy()
    expect(fact('category:Feeding / Groceries')).toBeTruthy()
    expect(fact('category:Transport')).toBeUndefined()
    expect(fact('biggest').text).toBe('The biggest single expense was ₦250,000 on Pharmacy, on 15 June.')
    expect(fact('priciestMonth').text).toBe('June cost the most: ₦253,000.')
    expect(fact('calmestMonth').text).toBe('March was the calmest full month: ₦108,000.')
    expect(fact('perDay').text).toBe('About ₦1,746 a day since 1 January.')
    expect(fact('noData').text).toBe('8 months have no records: February, April, May, July, August, September, October and November.')
  })

  it('keeps the flat light, labelled rough, and never a headline', () => {
    const flat = fact('flat')
    expect(flat.text).toBe('If you had saved it all: about 1.5% of a ₦40,000,000 two-bedroom flat in Lagos. Roughly.')
    expect(flat.numbers).toEqual(expect.arrayContaining([1.5, 40000000]))
    expect(facts.at(-1).key).toBe('flat')
  })

  it('has no facts for an empty year and no emoji anywhere', () => {
    expect(buildYearFacts(yearRecap({ wallets, rows: [], year: YEAR, through: THROUGH }))).toEqual([])
    expect(facts.some((f) => /\p{Extended_Pictographic}/u.test(f.text))).toBe(false)
  })

  it('every computed sentence passes the same review a model sentence must', () => {
    const { accepted, rejected } = reviewRecap(plainSentences(facts), facts, { maxSentences: YEAR_MAX_SENTENCES })
    expect(rejected).toEqual([])
    expect(accepted).toHaveLength(facts.length)
    expect(facts.length).toBeLessThanOrEqual(YEAR_MAX_SENTENCES)
  })

  it('a model sentence with an invented figure cannot pass', () => {
    const proposal = [
      { sentence: 'You spent ₦618,000 in 2026.', cites: 'spent' },
      { sentence: 'That is about 15 flats.', cites: 'flat' },
      { sentence: 'June cost ₦999,000.', cites: 'priciestMonth' },
    ]
    const { accepted, rejected } = reviewRecap(proposal, facts, { maxSentences: YEAR_MAX_SENTENCES })
    expect(accepted.map((a) => a.cites)).toEqual(['spent'])
    expect(rejected).toHaveLength(2)
  })
})

describe('buildYearPrompt', () => {
  it('lists the facts by key, and says so when there are none', () => {
    const prompt = buildYearPrompt(facts)
    expect(prompt).toContain('- spent: From 1 January to 20 December 2026 you spent ₦618,000.')
    expect(buildYearPrompt([])).toMatch(/none/)
  })
})

describe('yearFigures', () => {
  it('keeps the numbers the sentences came from, and no payee or narration', () => {
    const f = yearFigures(recap)
    expect(f).toMatchObject({ year: 2026, through: '2026-12-20', spent: 618000, income: 1200000, net: 582000, transactionCount: 14 })
    expect(f.months).toHaveLength(12)
    expect(f.months[1]).toEqual({ month: '2026-02', hasData: false, spent: null, income: null })
    expect(f.biggest).toEqual({ amount: 250000, category: 'Pharmacy', date: '2026-06-15' })
    expect(JSON.stringify(f)).not.toMatch(/Reddington|Surgery/)
  })
})

describe('yearPush', () => {
  it('fits the push payload and opens Daily HQ', () => {
    const push = yearPush(recap)
    expect(push.title).toBe('Your 2026 in review')
    expect(push.body).toBe('₦618,000 spent from 1 January to 20 December; ₦1,200,000 came in. The months, the categories and one rough flat are on Daily HQ.')
    expect(push.url).toBe('/')
    expect(() => toPushPayload(push)).not.toThrow()
  })
})
