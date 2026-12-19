import { useLayoutEffect, useRef, useState } from 'react'
import { applyAmountEdit, groupAmount } from '../../lib/amountInput'
import { readoutSizeClass } from './Readout'

/**
 * The amount being typed, as a large live figure: grouped as you type
 * ("1,250,000.5") on the system decimal keyboard, stepping down in size by
 * the naira overflow rule so it never wraps.
 *
 * It is a plain text field, not `type="number"`: a number field cannot show
 * commas and reports nothing about the caret. The caller keeps holding the
 * ungrouped canonical string ("1250000.5"), so `parseFloat(value)` works as
 * it did. Every edit goes through `applyAmountEdit` (src/lib/amountInput.js),
 * which also says where the caret belongs once the commas have moved.
 *
 * Focus shows as the accent underline on the wrapper (`.amount-input` in
 * index.css drops the outline). No `.money` class: a figure being typed must
 * not blur in zen mode.
 *
 * @param {object} props
 * @param {string} [props.id] - for the caller's `<label htmlFor>`
 * @param {string} props.value - canonical amount: digits, a dot, two decimals
 * @param {(value: string) => void} props.onChange - gets the canonical amount
 * @param {() => void} [props.onEnter] - Enter (the keyboard's Next key)
 * @param {React.RefObject<HTMLInputElement>} [props.inputRef] - a ref object, to focus the field
 * @param {string} [props.placeholder]
 */
export default function AmountField({ id, value, onChange, onEnter, inputRef, placeholder = '0' }) {
  const text = groupAmount(value)
  const sizeClass = readoutSizeClass('display', 1 + Math.max(1, text.length))

  const ownRef = useRef(null)
  const fieldRef = inputRef ?? ownRef
  const caretRef = useRef(null) // where the caret belongs after the next paint
  // Bumped on every edit: a refused keystroke changes no prop, but the field
  // must still re-render to throw the browser's own text away.
  const [tick, setTick] = useState(0)

  const handleChange = (e) => {
    const next = e.target.value
    const r = applyAmountEdit(text, next, e.target.selectionStart ?? next.length, {
      forward: e.nativeEvent?.inputType === 'deleteContentForward',
    })
    caretRef.current = r.caret
    if (r.value !== value) onChange(r.value)
    setTick((n) => n + 1)
  }

  // React puts the caret at the end when it rewrites the value. Put it back
  // beside the character it was after.
  useLayoutEffect(() => {
    const el = fieldRef.current
    const c = caretRef.current
    if (!el || c == null) return
    caretRef.current = null
    if (globalThis.document?.activeElement === el) el.setSelectionRange(c, c)
  }, [text, tick, fieldRef])

  return (
    <div
      className={`amount-field inline-flex items-baseline justify-center border-b-2 border-border-strong focus-within:border-accent pb-1 font-sans tabular-nums text-foreground ${sizeClass}`}
    >
      <span aria-hidden="true" className="text-muted mr-1">₦</span>
      <input
        ref={fieldRef}
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="next"
        value={text}
        placeholder={placeholder}
        onChange={handleChange}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onEnter?.()
        }}
        style={{ width: `${Math.max(1, text.length)}ch` }}
        className="amount-input bg-transparent border-none p-0 font-semibold placeholder:text-hint"
      />
    </div>
  )
}
