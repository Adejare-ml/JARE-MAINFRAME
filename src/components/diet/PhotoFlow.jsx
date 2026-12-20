import { useEffect, useRef, useState } from 'react'
import { prepareImage } from '../../lib/imagePrep'
import { MODEL_LABELS } from '../../lib/diet/merge'
import { sumNutrition, round1 } from '../../lib/diet/nutrition'
import { mealVerdict } from '../../lib/diet/verdict'
import { SLOT_LABELS, slotForHour, localHour } from '../../lib/diet/totals'
import { needsCoach } from '../../lib/diet/coach'
import { hasColumn } from '../../lib/schema'
import { toast } from '../../lib/toast'
import { haptics } from '../../lib/haptics'
import { uploadPhoto, analyzePhoto, acceptPhotoMeal, discardPhotoMeal, photoUrl, loadEstimates, coachMeal, beginPhotoRead, settlePhoto, afterPhotoLogged, findPhotoMeal } from './api'
import VerdictBadge from './VerdictBadge'
import Readout from '../ui/Readout'
import { SheetBox } from './parts'
import ListRow, { ListRows } from '../ui/ListRow'
import Button, { Spinner } from '../ui/Button'
import Icon from '../ui/Icon'
import StatusDot from '../ui/StatusDot'

/** 1024 px on the long side, as the build spec asks; JPEG at imagePrep's quality. */
const PHOTO_EDGE = 1024
/** Big enough that the 1024 px encoding is never stepped down for size. */
const PHOTO_MAX_CHARS = 1_400_000

/**
 * A photo, from the shutter to the logged reading.
 *
 *   1. prepareImage (src/lib/imagePrep.js) resizes to 1024 px and fixes bad
 *      light on the phone, and makes a 640 px copy for NVIDIA.
 *   2. The 1024 px photo goes to the private meal-photos bucket.
 *   3. diet-photo has Claude (Opus, high effort) and NVIDIA study it, merges
 *      them, logs the meal and seals it.
 *   4. The reading is shown as it was logged: each item with the amount, the
 *      calories and what the model saw that set the amount.
 *
 * The reading is final. The owner asked for this: "you have to be the point
 * of reason and honesty". Until 054 the result opened in ParsedReview with
 * steppers, a remove button per item and a Discard, so a photo could be
 * talked down to a smaller number. Now there is nothing to adjust, and the
 * database refuses an edit or a delete of a sealed photo meal even if a
 * screen tried (supabase/migrations/054_photo_meal_lock.sql).
 *
 * Opened two ways: with a fresh `file` from the camera, or with an existing
 * photo `meal` from the Today list. A meal the old flow left at 'auto' can
 * only be accepted as read.
 *
 * A meal that cannot be lost or logged twice (Dec 2026). diet-photo logs
 * and seals the meal on the server, so the phone losing the answer does not
 * mean nothing was logged. Every read now ends in settlePhoto (api.js,
 * src/lib/diet/photoAttempt.js), which looks the meal up by its client id
 * before deleting anything:
 *   - found: shown here as logged, and its photo is kept;
 *   - a definite "nothing logged" (no food, no model answered): the photo
 *     is deleted, as before;
 *   - no answer at all (dropped connection, gateway timeout): the photo is
 *     kept and the owner can check again; Diet settles it on its next open.
 * The verdict is written by diet-photo itself, and the coach is asked the
 * moment the answer arrives, not on Done, so closing the sheet with the X
 * loses neither. Nothing here deletes a meal.
 */
export default function PhotoFlow({ file = null, meal = null, lib, todayLogs = [], onDone, onCancel }) {
  const [stage, setStage] = useState(meal ? 'result' : 'preparing')
  const [preview, setPreview] = useState(null)
  const [result, setResult] = useState(() => (meal ? fromMeal(meal) : null))
  // The stored meal on show: the one passed in, or one found after a lost answer.
  const [shown, setShown] = useState(meal)
  const [recovered, setRecovered] = useState(false)
  const [models, setModels] = useState([])
  const [error, setError] = useState(null)
  const [elapsed, setElapsed] = useState(0)
  const [busy, setBusy] = useState(false)
  const [recheck, setRecheck] = useState(0)
  const path = useRef(meal?.photo_path ?? null)
  const sentAt = useRef(0)
  const started = useRef(0)
  const settings = lib?.settings
  const coach = hasColumn('meal_logs.coach')

  // A fresh photo: prepare, upload, read, settle.
  useEffect(() => {
    if (!file) return
    let cancelled = false
    started.current = Date.now()
    const show = (next) => !cancelled && apply(next)
    const apply = ({ stage: st, result: r = null, meal: m = null, recovered: rec = false, error: e = null, models: ms = null }) => {
      if (ms) setModels(ms)
      if (r) setResult(r)
      setShown(m)
      setRecovered(rec)
      setError(e)
      setStage(st)
    }
    ;(async () => {
      let uploaded = null
      try {
        const prepared = await prepareImage(file, { maxEdge: PHOTO_EDGE, maxChars: PHOTO_MAX_CHARS })
        if (cancelled) return
        setPreview(prepared.previewUrl)
        setStage('uploading')
        uploaded = await uploadPhoto(prepared)
        path.current = uploaded
        if (cancelled) {
          // Closed before the read was asked for: nothing can have been logged.
          await discardPhotoMeal({ photo_path: uploaded }).catch(() => {})
          return
        }
        setStage('reading')
        sentAt.current = Date.now()
        beginPhotoRead(uploaded, sentAt.current)
        const res = await analyzePhoto({ path: uploaded, small: prepared.small?.base64 })
        if (!cancelled && res.models?.length) setModels(res.models)
        if (!cancelled) setStage('checking')
        // From here on it runs even if the sheet was closed: the meal is settled either way.
        const settled = await settlePhoto({ path: uploaded, startedAt: sentAt.current, outcome: res.outcome, mealId: res.meal_id, reason: res.reason })
        if (settled.state === 'logged') {
          if (res.entry) {
            // The answer arrived. diet-photo wrote the verdict (a deploy from
            // before Dec 2026 did not: verdict is then missing from the answer).
            if (res.verdict === undefined) afterPhotoLogged({ path: uploaded, settings, coach: needsCoach({ source: 'photo' }) && coach })
            else if (needsCoach({ source: 'photo' }) && coach) coachMeal(settled.mealId)
            show({ stage: 'result', result: { mealId: settled.mealId, sealed: res.sealed !== false, slot: slotForHour(localHour()), items: res.entry.items, note: (res.entry.questions || []).join(' ') || null, single: res.entry.single_model } })
            return
          }
          // Logged, but the answer was lost (or the photo was already logged): show the stored meal.
          const row = await afterPhotoLogged({ path: uploaded, meal: settled.meal ?? (await findPhotoMeal(uploaded).catch(() => null)), settings, coach: needsCoach({ source: 'photo' }) && coach })
          if (!row) return show({ stage: 'unsure', error: 'the meal was logged but could not be loaded' })
          const ms = await loadEstimates(row.id).catch(() => [])
          show({ stage: 'result', result: fromMeal(row), meal: row, recovered: !res.entry, models: ms })
          return
        }
        if (settled.state === 'nofood') return show({ stage: 'nofood' })
        if (settled.state === 'failed') return show({ stage: 'error', error: settled.reason || res.reason || 'something went wrong' })
        show({ stage: 'unsure', error: res.reason || settled.reason })
      } catch (err) {
        // After the read was asked for, a failure proves nothing: keep the
        // photo; Check again, or the next open of Diet, settles it.
        if (sentAt.current) return show({ stage: 'unsure', error: err.message })
        // prepareImage or the upload failed: the read was never asked for,
        // so nothing was logged.
        show({ stage: 'error', error: err.message || 'something went wrong' })
      }
    })()
    return () => {
      cancelled = true
    }
    // settings and coach are read once, for the meal this photo makes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file])

  // "Check again", after a read whose answer never came.
  useEffect(() => {
    if (!recheck || !path.current) return
    let cancelled = false
    ;(async () => {
      const settled = await settlePhoto({ path: path.current, startedAt: sentAt.current, outcome: 'unknown' })
      if (cancelled) return
      if (settled.state === 'logged') {
        const row = await afterPhotoLogged({ path: path.current, meal: settled.meal, settings, coach: needsCoach({ source: 'photo' }) && coach })
        const ms = row ? await loadEstimates(row.id).catch(() => []) : []
        if (cancelled) return
        if (!row) {
          setStage('unsure')
          return
        }
        setModels(ms)
        setResult(fromMeal(row))
        setShown(row)
        setRecovered(true)
        setStage('result')
      } else if (settled.state === 'failed') {
        setError(settled.reason || 'nothing was logged')
        setStage('error')
      } else {
        setStage('unsure')
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recheck])

  // An existing meal: its photo and how each model did.
  useEffect(() => {
    if (!meal) return
    let url = null
    if (meal.photo_path) photoUrl(meal.photo_path).then((u) => setPreview((url = u)))
    loadEstimates(meal.id).then(setModels)
    return () => url && URL.revokeObjectURL(url)
  }, [meal])

  useEffect(() => {
    if (stage === 'result' || stage === 'error' || stage === 'nofood' || stage === 'unsure') return
    const t = setInterval(() => setElapsed(Math.round((Date.now() - started.current) / 1000)), 500)
    return () => clearInterval(t)
  }, [stage])

  const items = result?.items || []
  const totals = sumNutrition(items)
  const earlier = todayLogs.filter((l) => l.id !== result?.mealId)
  // A stored meal shows the verdict it was logged with; a fresh reading, the rule's verdict now.
  const verdict = shown?.verdict ? { verdict: shown.verdict, reason: shown.reason } : mealVerdict({ settings, slot: result?.slot, meal: totals, earlier })
  const unaccepted = shown?.status === 'auto'

  // The meal is already logged and has its verdict; Done only closes the
  // sheet (or accepts a meal an older flow left unchecked).
  const finish = async () => {
    setBusy(true)
    try {
      let saved = { id: result.mealId, kcal: totals.kcal }
      if (unaccepted) saved = (await acceptPhotoMeal(result.mealId)) || saved
      haptics.confirm()
      if (!meal || unaccepted) toast.success(`${Number(saved.kcal ?? totals.kcal).toLocaleString()} kcal logged`)
      onDone?.(saved)
    } catch (err) {
      toast.error('Not saved: ' + (err.message || 'check connection'))
    } finally {
      setBusy(false)
    }
  }

  const photo = preview && <img src={preview} alt="The meal" className="w-full max-h-56 object-cover rounded-panel border border-border bg-surface-2" />

  if (stage === 'result' && result) {
    return (
      <div className="space-y-3" aria-label="The reading">
        {photo}
        <div className="flex items-end justify-between gap-3">
          <Readout
            kind="number"
            label={SLOT_LABELS[result.slot] || 'Meal'}
            value={totals.kcal}
            unit="kcal"
            sub={`${round1(totals.protein_g)} g protein · ${round1(totals.carbs_g)} g carbs · ${round1(totals.fat_g)} g fat`}
          />
          <span className="shrink-0 pb-1">
            <VerdictBadge verdict={verdict.verdict} />
          </span>
        </div>

        <SheetBox label="What the model saw" meta={`${items.length} item${items.length === 1 ? '' : 's'}`}>
          <ListRows as="ul">
            {items.map((it, i) => (
              <ListRow
                key={i}
                as="li"
                wrap
                title={
                  <>
                    {it.name}
                    {it.hidden && <span className="text-body-sm text-muted"> (hidden)</span>}
                  </>
                }
                subtitle={`${round1(it.grams)} g${basisOf(it) ? ` · ${basisOf(it)}` : ''}`}
                trailing={<span className="font-medium text-foreground tabular-nums whitespace-nowrap">{Number(it.kcal).toLocaleString()}</span>}
              />
            ))}
          </ListRows>
        </SheetBox>

        {recovered && <p className="text-body-sm text-foreground">The answer was lost on the way back, but the meal was logged. Here it is; it was logged once.</p>}
        {verdict.reason && <p className="text-body-sm text-muted">{verdict.reason}</p>}
        {result.note && <p className="text-body-sm text-muted">{result.note}</p>}

        {models.length > 0 && (
          <ul className="flex flex-wrap gap-x-4 gap-y-1" aria-label="How each model did">
            {models.map((m) => (
              <li key={m.model_key} className="inline-flex items-center gap-1.5 type-data text-muted" title={m.reason || m.model_id}>
                <StatusDot status={m.status === 'ok' ? 'ok' : 'muted'} />
                {MODEL_LABELS[m.model_key]} {m.status === 'ok' ? `${(m.latency_ms / 1000).toFixed(1)} s` : m.status}
              </li>
            ))}
          </ul>
        )}

        <p className="flex items-start gap-2 text-body-sm text-muted-dim">
          <Icon name="lock" size={16} className="shrink-0 mt-0.5" />
          <span>
            {unaccepted && recovered
              ? 'Logged, but not sealed before the connection dropped. Accept it as read; the amounts cannot be changed.'
              : unaccepted
              ? 'Logged before photo readings became final. Accept it as read; the amounts cannot be changed.'
              : 'Logged as read. A photo reading is final: it cannot be edited or deleted.'}
          </span>
        </p>

        <Button full onClick={finish} loading={busy}>
          {busy ? 'Saving…' : unaccepted ? 'Accept as read' : 'Done'}
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-3" aria-live="polite">
      {photo}
      {(stage === 'preparing' || stage === 'uploading' || stage === 'reading' || stage === 'checking') && (
        <p className="flex items-center gap-2 text-body text-foreground">
          <Spinner size={16} />
          <span>{stage === 'preparing' ? 'Getting the photo ready…' : stage === 'uploading' ? 'Saving the photo…' : stage === 'reading' ? 'Studying the plate…' : 'Checking whether it was logged…'}</span>
          <span className="type-data text-muted-dim tabular-nums">{elapsed} s</span>
        </p>
      )}
      {stage === 'nofood' && <p className="text-body text-foreground">No food in that photo. Nothing was logged and the photo was deleted.</p>}
      {stage === 'error' && (
        <p className="text-body-sm text-warn" role="alert">
          Could not read the photo: {error}. Nothing was logged. Try another photo.
        </p>
      )}
      {stage === 'unsure' && (
        <div className="space-y-3" role="alert">
          <p className="flex items-start gap-2 text-body-sm text-foreground">
            <StatusDot status="warn" className="mt-1.5 shrink-0" />
            <span>
              The answer did not come back{error ? ` (${error})` : ''}, so it is not known yet whether the meal was logged. The photo is kept. If the reading finishes, the
              meal will be on Today; it cannot be logged twice. Do not take another photo of this plate.
            </span>
          </p>
          <Button
            full
            onClick={() => {
              setStage('checking')
              setRecheck((n) => n + 1)
            }}
          >
            Check again
          </Button>
        </div>
      )}
      {(stage === 'error' || stage === 'nofood' || stage === 'unsure') && (
        <Button variant="secondary" full onClick={onCancel}>
          Back
        </Button>
      )}
    </div>
  )
}

/** What the model said set the amount: the merged item keeps each model's raw answer. */
function basisOf(item) {
  const est = item.estimates || {}
  return est.claude?.basis || est.nvidia?.basis || est.ollama?.basis || item.basis || ''
}

/** A stored photo meal in the shape the result reads. */
function fromMeal(meal) {
  const items = [...(meal.meal_items || [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
  return { mealId: meal.id, sealed: meal.status !== 'auto', slot: meal.meal_slot, items, note: null, single: false }
}
