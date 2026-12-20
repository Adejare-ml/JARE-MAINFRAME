import { useState, useEffect } from 'react'
import { supabase } from '../../lib/supabase'
import { yearRecap } from '../../lib/yearRecap'
import { loadYearInputs, loadYearRecapRow } from '../../lib/yearData'
import { shortDay } from '../../lib/dayMath'
import Panel from '../ui/Panel'
import Readout from '../ui/Readout'
import Stat from '../ui/Stat'
import Money from '../ui/Money'
import Label from '../ui/Label'
import ListRow, { ListRows } from '../ui/ListRow'
import ProgressBar from '../ui/ProgressBar'
import CategoryMark from '../ui/CategoryMark'
import Button from '../ui/Button'
import Icon from '../ui/Icon'

/**
 * The Year in review: 1 January to `through`, worked out here from the
 * ledger by src/lib/yearRecap.js (each month is monthPosition's own
 * reading), with the few sentences scripts/year-recap.mjs stored on 20
 * December under it when there are some.
 *
 * Daily HQ shows it open from 20 December to 31 January; Budget keeps it
 * closed until tapped, so a year of rows is read only when someone asks.
 * Figure size, never display: both pages already have their one hero.
 *
 * @param {{year: number, through: string, defaultOpen?: boolean}} props
 */
export default function YearReview({ year, through, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen)
  const [attempt, setAttempt] = useState(0)
  // What was read, and for which year, day and attempt: a result for another
  // key is a read still under way, so nothing is set before the read returns.
  const [result, setResult] = useState({ key: null, error: null, recap: null, stored: null, truncated: false, coveredFrom: null })
  const key = `${year}|${through}|${attempt}`

  useEffect(() => {
    if (!open) return undefined
    let cancelled = false
    Promise.all([loadYearInputs(supabase, { year, through }), loadYearRecapRow(supabase, year)])
      .then(([inputs, stored]) => {
        if (cancelled) return
        const recap = yearRecap({ wallets: inputs.wallets, rows: inputs.rows, year, through })
        setResult({ key, error: null, recap, stored, truncated: inputs.truncated, coveredFrom: inputs.coveredFrom })
      })
      .catch((err) => {
        if (cancelled) return
        console.warn('Could not read the year:', err?.message || err)
        setResult({ key, error: err?.message || 'the ledger could not be read', recap: null, stored: null, truncated: false, coveredFrom: null })
      })
    return () => {
      cancelled = true
    }
  }, [open, year, through, key])

  const wholeYear = through.slice(5) === '12-31'
  const meta = wholeYear ? String(year) : `${year} · to ${shortDay(through)}`

  if (!open) {
    return (
      <Panel label="Year in review" meta={String(year)} flush>
        <ListRow
          onClick={() => setOpen(true)}
          title={wholeYear ? `${year}, the whole year` : `${year} so far`}
          subtitle="What went out and came in since 1 January, month by month"
          trailing={<Icon name="chevD" size={18} className="text-muted" />}
        />
      </Panel>
    )
  }

  const { error, recap, stored, truncated, coveredFrom } = result

  if (result.key !== key) {
    return (
      <Panel label="Year in review" meta={meta}>
        <p className="text-body-sm text-muted">Reading the year from the ledger.</p>
      </Panel>
    )
  }

  if (error) {
    return (
      <Panel label="Year in review" meta={meta} tone="warn">
        <p className="text-body-sm text-foreground">The year could not be read: {error}.</p>
        <div className="mt-2">
          <Button size="sm" variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        </div>
      </Panel>
    )
  }

  if (recap.monthsWithData === 0) {
    return (
      <Panel label="Year in review" meta={meta}>
        <p className="text-body-sm text-muted">Nothing recorded in {year} yet.</p>
      </Panel>
    )
  }

  const peak = recap.priciestMonth?.spent || 0
  const sentences = Array.isArray(stored?.sentences) ? stored.sentences : []
  const last = recap.months.at(-1)
  const startMonth = recap.months.find((m) => m.startsOn)

  return (
    <Panel label="Year in review" meta={meta} flush>
      <div className="px-3 py-3 lg:px-4 space-y-3 border-b border-border">
        <Readout
          label="Spent since 1 January"
          value={recap.spent}
          whole
          sub={`Across ${recap.transactionCount} transactions. Moves between your own accounts, and refunds, are left out.`}
        />
        <div className="grid grid-cols-3 gap-3">
          <Stat label="Came in" value={<Money amount={recap.income} kobo={false} tone={recap.income > 0 ? 'positive' : 'default'} />} />
          <Stat label="Net" value={<Money amount={recap.net} kobo={false} sign tone={recap.net < 0 ? 'danger' : recap.net > 0 ? 'positive' : 'default'} />} />
          <Stat label="A day" value={<Money amount={recap.perDay?.amount || 0} kobo={false} />} />
        </div>
        {truncated && (
          <p className="text-body-sm text-warn">Only rows from {shortDay(coveredFrom)} on could be read; the year is counted from there.</p>
        )}
      </div>

      <div className="px-3 py-3 lg:px-4 border-b border-border">
        <Label as="h3" className="block mb-2">By month</Label>
        <ul className="space-y-2">
          {recap.months.map((m) => (
            <li key={m.month} className="grid grid-cols-[2.25rem_1fr_6.5rem] items-center gap-3 text-body-sm">
              <span className="text-muted">{m.label.slice(0, 3)}</span>
              {m.hasData ? (
                <ProgressBar value={m.spent} max={peak || 1} label={`${m.label}: share of the dearest month`} />
              ) : (
                <span aria-hidden="true" className="h-px w-full bg-border" />
              )}
              <span className="text-right">
                {m.hasData ? <Money amount={m.spent} kobo={false} /> : <span className="text-muted-dim">No data</span>}
              </span>
            </li>
          ))}
        </ul>
        {(startMonth || (last?.partial && last.hasData)) && (
          <p className="mt-2 text-body-sm text-muted-dim">
            {startMonth && `The ledger starts on ${shortDay(startMonth.startsOn)}, so ${startMonth.label} counts from there. `}
            {last?.partial && last.hasData && last !== startMonth && `${last.label} counts to the ${ordinal(Number(through.slice(8)))}.`}
          </p>
        )}
      </div>

      <ListRows>
        {recap.biggest && (
          <ListRow
            leading={<CategoryMark category={recap.biggest.category} />}
            title="Biggest expense"
            subtitle={`${recap.biggest.category} · ${shortDay(recap.biggest.date)}`}
            trailing={<Money amount={recap.biggest.amount} />}
          />
        )}
        {recap.priciestMonth && (
          <ListRow title="Most expensive month" subtitle={recap.priciestMonth.label} trailing={<Money amount={recap.priciestMonth.spent} />} />
        )}
        {recap.calmestMonth && (
          <ListRow title="Calmest full month" subtitle={recap.calmestMonth.label} trailing={<Money amount={recap.calmestMonth.spent} />} />
        )}
      </ListRows>

      {recap.topCategories.length > 0 && (
        <>
          <div className="px-3 pt-3 pb-1 lg:px-4 border-t border-border">
            <Label as="h3">Where it went</Label>
          </div>
          <ListRows>
            {recap.topCategories.map((c) => (
              <ListRow
                key={c.category}
                leading={<CategoryMark category={c.category} />}
                title={c.category}
                subtitle={`${Math.round(c.share * 100)}% of spending`}
                trailing={<Money amount={c.total} />}
              />
            ))}
          </ListRows>
        </>
      )}

      {sentences.length > 0 && (
        <div className="px-3 py-3 lg:px-4 border-t border-border">
          <Label as="h3" className="block mb-2">
            In a few words{stored?.through && stored.through !== through ? `, as of ${shortDay(stored.through)}` : ''}
          </Label>
          <ul className="space-y-1.5">
            {sentences.map((s, i) => (
              <li key={i} className="text-body text-foreground money whitespace-normal">
                {s.sentence}
              </li>
            ))}
          </ul>
        </div>
      )}

      {recap.savedItAll && (
        <p className="px-3 py-3 lg:px-4 border-t border-border text-body-sm text-muted money whitespace-normal">
          If you had saved it all: {recap.savedItAll.text}. Roughly; the price is a round guess.
        </p>
      )}
    </Panel>
  )
}

/** 1st, 2nd, 3rd, 20th. */
function ordinal(n) {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${n}th`
  return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'}`
}
