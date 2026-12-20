import { Fragment, useEffect, useId, useMemo, useState } from 'react'
import Panel from '../ui/Panel'
import Readout from '../ui/Readout'
import Money from '../ui/Money'
import Button from '../ui/Button'
import Skeleton from '../ui/Skeleton'
import TimeSeries from '../ui/TimeSeries'
import ExpectedIncomeSheet from './ExpectedIncomeSheet'
import { supabase } from '../../lib/supabase'
import { toDateOnly } from '../../lib/queries'
import { useSystemStatus } from '../../lib/useSystemStatus'
import { buildForecast, backtestForecast, describeAccuracy, settledThrough } from '../../lib/forecast'
import { describeForecastPanel, describeForecastState } from '../../lib/forecastCopy'
import { loadForecastInputs } from '../../lib/forecastData'
import { shortDay } from '../../lib/dayMath'

/**
 * The height of the default view at 360px wide (items 1 to 6 of the layout),
 * measured on /budget?fixture (580px). The skeleton and the loaded
 * body share it, so Wallets and This month do not jump when the forecast lands.
 */
const FORECAST_PANEL_HEIGHT = 580

const CHART_LABEL = 'Liquid balance, history and forecast'

/** A sentence of strings and amounts; amounts go through Money so zen mode blurs them. */
function Segs({ segments }) {
  return segments.map((seg, i) =>
    typeof seg === 'string' ? <Fragment key={i}>{seg}</Fragment> : <Money key={i} amount={seg.money} kobo={false} sign={Boolean(seg.sign)} />,
  )
}

/** The legend's four swatches, drawn as the chart draws them. */
const SWATCHES = {
  forecast: <span aria-hidden="true" className="inline-block w-4 border-t border-dashed border-muted" />,
  band: <span aria-hidden="true" className="inline-block w-4 h-2 bg-surface-2 border-y border-border" />,
  out: <span aria-hidden="true" className="inline-block w-0.5 h-2 bg-foreground" />,
  in: <span aria-hidden="true" className="inline-block w-0.5 h-2 bg-accent" />,
}

/** The date of the newest finished morning audit, in local time, or null. */
function lastAuditDateOf(runs) {
  let newest = null
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!run || run.job !== 'claude-audit' || !run.ok || !run.finished_at) continue
    const at = new Date(run.finished_at)
    if (Number.isNaN(at.getTime())) continue
    if (!newest || at > newest) newest = at
  }
  return newest ? toDateOnly(newest) : null
}

/** The detected arrival as a pin the sheet can start from. */
function suggestionFrom(forecast) {
  const arrival = forecast?.status === 'ok' ? forecast.arrival : null
  if (!arrival || arrival.source !== 'detected' || arrival.kind !== 'income') return null
  const event = forecast.events.find((e) => e.source === 'detected' && e.kind === 'income' && e.date === arrival.date)
  return { date: arrival.date, amount: arrival.amount, repeat: event?.meta?.interval === 'monthly' ? 'monthly' : 'none' }
}

/**
 * Balance ahead: how much can be spent each day until money next arrives,
 * the lowest point before then, and the chart of both, behind a Preview label.
 * Every word comes from src/lib/forecastCopy.js; every figure from
 * src/lib/forecast.js. Current month only (Budget decides).
 *
 * @param {object} props
 * @param {object[]} props.wallets - Budget's wallets
 */
export default function ForecastPanel({ wallets }) {
  const today = toDateOnly(new Date())
  const { rows: runs } = useSystemStatus()
  const settled = settledThrough({ today, lastAuditDate: lastAuditDateOf(runs) })
  const walletKey = (wallets || []).map((w) => `${w.id}:${w.balance}:${w.is_active}`).join('|')

  const [inputs, setInputs] = useState(null)
  const [error, setError] = useState(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [scrub, setScrub] = useState(null)
  const [open, setOpen] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)
  const detailsId = useId()

  useEffect(() => {
    let cancelled = false
    loadForecastInputs(supabase, { today })
      .then((loaded) => {
        if (cancelled) return
        setInputs(loaded)
        setError(null)
      })
      .catch((err) => {
        if (cancelled) return
        console.warn('Forecast: could not load', err)
        setError(err)
      })
    return () => {
      cancelled = true
    }
    // A refetch when the balances or the pin change; `today` moves with them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walletKey, reloadKey])

  // The wallets as of their key: Budget hands over a new array on every
  // realtime refresh, and that alone must not rebuild the forecast.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stableWallets = useMemo(() => wallets || [], [walletKey])

  const result = useMemo(() => {
    if (!inputs) return null
    const forecast = buildForecast({ today, wallets: stableWallets, settledThrough: settled, ...inputs })
    const backtest = backtestForecast({
      today,
      wallets: stableWallets,
      transactions: inputs.transactions,
      snapshots: inputs.snapshots,
      coveredFrom: inputs.coveredFrom,
    })
    return { forecast, accuracy: describeAccuracy(backtest) }
  }, [inputs, stableWallets, settled, today])

  const chartProps = useMemo(() => {
    const forecast = result?.forecast
    if (!forecast || forecast.status !== 'ok') return null
    const tone = describeForecastPanel({ forecast, accuracy: result.accuracy, scrub: null }).second.tone
    return {
      history: forecast.history || [],
      forecast: forecast.days.map((day, i) => (i === 0 ? { ...day, start: forecast.startBalance } : day)),
      events: forecast.events,
      low: forecast.low ? { date: forecast.low.date, value: forecast.low.value, tone } : null,
      axisLabels: forecast.arrival ? [{ date: forecast.arrival.date, text: shortDay(forecast.arrival.date), priority: 4 }] : [],
    }
  }, [result])

  const pin = inputs?.expectedIncome || null
  const onSaved = (next) => setInputs((prev) => (prev ? { ...prev, expectedIncome: next } : prev))
  const sheet = (
    <ExpectedIncomeSheet
      isOpen={sheetOpen}
      onClose={() => setSheetOpen(false)}
      pin={pin}
      suggestion={suggestionFrom(result?.forecast)}
      today={today}
      onSaved={onSaved}
    />
  )

  if (!inputs) {
    return (
      <Panel label="Balance ahead" meta="Preview">
        {error ? (
          <div className="space-y-3">
            <p className="text-body-sm text-muted">The forecast could not load.</p>
            <Button size="sm" variant="ghost" onClick={() => setReloadKey((k) => k + 1)}>
              Retry
            </Button>
          </div>
        ) : (
          <div style={{ height: FORECAST_PANEL_HEIGHT }}>
            <Skeleton className="h-full" />
          </div>
        )}
      </Panel>
    )
  }

  const { forecast, accuracy } = result

  if (forecast.status !== 'ok') {
    const history = forecast.reason === 'history' && Array.isArray(forecast.history) ? forecast.history : []
    return (
      <Panel label="Balance ahead" meta="Preview">
        <div className="space-y-3">
          <p className="text-body-sm text-muted">{describeForecastState(forecast)}</p>
          {history.length >= 2 && <TimeSeries variant="compact" label="Liquid balance" history={history} />}
          <Button size="sm" variant="ghost" onClick={() => setSheetOpen(true)}>
            {pin ? 'Edit income' : 'Pin income'}
          </Button>
        </div>
        {sheet}
      </Panel>
    )
  }

  const copy = describeForecastPanel({ forecast, accuracy, scrub })

  return (
    <Panel label="Balance ahead" meta="Preview">
      <div style={{ minHeight: FORECAST_PANEL_HEIGHT }}>
        <Readout
          whole
          size="figure"
          label={copy.headline.label}
          value={copy.headline.value}
          unit={copy.headline.unit}
          tone={copy.headline.tone}
          sub={copy.headline.lines.map((line, i) => (
            <span key={i} className="block">
              <Segs segments={line} />
            </span>
          ))}
        />

        <div className="h-[88px] overflow-hidden mt-3">
          <Readout
            whole
            size="figure"
            label={copy.second.label}
            value={copy.second.value}
            tone={copy.second.tone}
            sub={copy.second.lines.map((line, i) => (
              <span key={i} className="block truncate">
                {line.length ? <Segs segments={line} /> : '\u00a0'}
              </span>
            ))}
          />
        </div>

        <TimeSeries label={CHART_LABEL} {...chartProps} onScrub={setScrub} />

        <ul className="flex flex-wrap gap-x-3 gap-y-1 type-data text-muted-dim mt-2">
          {copy.legend.map((item) => (
            <li key={item.key} className="inline-flex items-center gap-1.5">
              {SWATCHES[item.key]}
              {item.text}
            </li>
          ))}
        </ul>

        <p className="text-body-sm text-muted mt-3">
          <Segs segments={copy.status} />
        </p>

        <div className="flex flex-wrap gap-2 mt-2">
          <Button size="sm" variant="ghost" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen((o) => !o)}>
            How this is worked out
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSheetOpen(true)}>
            {copy.pinAction}
          </Button>
        </div>

        <div id={detailsId} hidden={!open} className="space-y-2 text-body-sm text-muted mt-2">
          {open && (
            <>
            {copy.details.map((group, i) => (
              <p key={i}>
                <Segs segments={group} />
              </p>
            ))}
              {copy.showReview && (
                <Button size="sm" variant="ghost" to="/transactions?filter=Review">
                  Review
                </Button>
              )}
            </>
          )}
        </div>
      </div>
      {sheet}
    </Panel>
  )
}
