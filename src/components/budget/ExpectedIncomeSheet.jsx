import { useState } from 'react'
import Sheet from '../ui/Sheet'
import Button from '../ui/Button'
import Label from '../ui/Label'
import Segmented from '../ui/Segmented'
import { Input } from '../ui/Field'
import { supabase } from '../../lib/supabase'
import { toast } from '../../lib/toast'
import { validateExpectedIncome } from '../../lib/forecast'
import { saveExpectedIncome } from '../../lib/forecastData'

const REPEAT_OPTIONS = [
  { value: 'none', label: 'Once' },
  { value: 'monthly', label: 'Monthly' },
]

/** What the form opens with: the pin, else the detected suggestion, else empty and monthly. */
function initialForm(pin, suggestion) {
  const from = pin || suggestion
  if (!from) return { date: '', amount: '', repeat: 'monthly' }
  return {
    date: from.date || '',
    amount: Number.isFinite(Number(from.amount)) && Number(from.amount) > 0 ? String(from.amount) : '',
    repeat: from.repeat === 'monthly' ? 'monthly' : 'none',
  }
}

/**
 * Pin the date and amount the forecast should expect money next. One pin at
 * most, once or monthly; stored as one user_settings row (forecastData.js).
 *
 * @param {object} props
 * @param {boolean} props.isOpen
 * @param {() => void} props.onClose
 * @param {{date: string, amount: number, repeat: 'none'|'monthly'}|null} props.pin - the stored pin
 * @param {{date: string, amount: number, repeat: 'none'|'monthly'}|null} props.suggestion - the detected arrival, when there is one
 * @param {string} props.today - YYYY-MM-DD
 * @param {(pin: object|null) => void} props.onSaved - after a save or a removal
 */
export default function ExpectedIncomeSheet({ isOpen, onClose, pin, suggestion, today, onSaved }) {
  const [form, setForm] = useState(() => initialForm(pin, suggestion))
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [wasOpen, setWasOpen] = useState(isOpen)

  // Each opening starts from what is stored now, not what was typed last time.
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (isOpen) {
      setForm(initialForm(pin, suggestion))
      setErrors({})
    }
  }

  const set = (patch) => setForm((f) => ({ ...f, ...patch }))

  const handleSave = async (event) => {
    event.preventDefault()
    const amount = form.amount.replace(/[,\s]/g, '')
    const check = validateExpectedIncome({ date: form.date, amount, repeat: form.repeat }, today)
    setErrors(check.errors)
    if (!check.ok) return
    const next = { date: form.date, amount: Number(amount), repeat: form.repeat }
    setSaving(true)
    try {
      await saveExpectedIncome(supabase, next)
      toast.success('Expected income saved')
      onSaved(next)
      onClose()
    } catch (err) {
      toast.error(`Could not save: ${err?.message || err}`)
    } finally {
      setSaving(false)
    }
  }

  const handleRemove = async () => {
    setRemoving(true)
    try {
      await saveExpectedIncome(supabase, null)
      toast.info('Pin removed')
      onSaved(null)
      onClose()
    } catch (err) {
      toast.error(`Could not save: ${err?.message || err}`)
    } finally {
      setRemoving(false)
    }
  }

  return (
    <Sheet isOpen={isOpen} onClose={onClose} title="Expected income">
      <form onSubmit={handleSave} className="px-4 pb-4 space-y-3 overflow-y-auto" noValidate>
        <p className="text-title text-foreground">Expected income</p>
        <p className="text-body-sm text-muted">
          {suggestion && !pin ? 'Filled in from your last three payments. Change it if it is wrong.' : 'Tell the forecast when money next arrives.'}
        </p>
        <Input label="Date" type="date" value={form.date} error={errors.date} onChange={(e) => set({ date: e.target.value })} />
        <Input
          label="Amount"
          inputMode="numeric"
          placeholder="0"
          value={form.amount}
          error={errors.amount}
          onChange={(e) => set({ amount: e.target.value })}
        />
        <div className="space-y-1.5">
          <Label as="p">Repeats</Label>
          <Segmented label="Repeats" full options={REPEAT_OPTIONS} value={form.repeat} onChange={(repeat) => set({ repeat })} />
        </div>
        <Button type="submit" full loading={saving}>
          Save
        </Button>
        {pin && (
          <Button variant="ghost" full loading={removing} onClick={handleRemove}>
            Remove pin
          </Button>
        )}
      </form>
    </Sheet>
  )
}
