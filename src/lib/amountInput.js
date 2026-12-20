/**
 * The quick log amount, as typed: a plain text field that shows the figure
 * grouped ("1,250,000.5") while the app keeps the ungrouped canonical string
 * ("1250000.5") that `parseFloat` and the validators already read.
 *
 * Pure string functions, no DOM. AmountField.jsx hands every change event to
 * `applyAmountEdit` and gets back the value to store, the text to show and
 * where the caret belongs, so the caret stays beside the character the owner
 * was working on while commas come and go around it.
 *
 * A canonical amount is digits, optionally a dot, then at most two digits:
 * no leading zeros except a lone `0` before the dot, and a trailing dot is
 * allowed while the kobo are still to be typed.
 */

/** The most digits before the decimal point: up to 999,999,999,999. */
export const MAX_INTEGER_DIGITS = 12

/** Kobo: two decimal places. */
export const MAX_DECIMALS = 2

const isDigit = (ch) => ch >= '0' && ch <= '9'

/**
 * Reduce any text to a canonical amount, carrying a caret through the change.
 *
 * Keeps the digits and the first dot and drops everything else; strips
 * leading zeros (a lone `0` stays); gives a bare leading dot its `0`; then
 * cuts the integer part to twelve digits and the decimals to two.
 *
 * @param {string} raw - whatever the field holds
 * @param {number} caret - an index into `raw`
 * @returns {{value: string, caret: number, overflow: boolean}} the canonical
 *   amount; the index in it that sits after the same character the caret was
 *   after; and whether `raw` held more integer digits or decimals than fit,
 *   judged before anything was cut
 */
export function sanitizeAmountAt(raw, caret) {
  const source = typeof raw === 'string' ? raw : ''
  let kept = ''
  let k = 0
  let hasDot = false
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    const keep = isDigit(ch) || (ch === '.' && !hasDot)
    if (!keep) continue
    if (ch === '.') hasDot = true
    kept += ch
    if (i < caret) k += 1
  }

  const dotAt = kept.indexOf('.')
  let integer = dotAt === -1 ? kept : kept.slice(0, dotAt)
  const decimals = dotAt === -1 ? '' : kept.slice(dotAt + 1)
  const overflow = integer.length > MAX_INTEGER_DIGITS || decimals.length > MAX_DECIMALS

  const stripped = integer.replace(/^0+(?=\d)/, '')
  k = Math.max(0, k - (integer.length - stripped.length))
  integer = stripped

  if (integer === '' && hasDot) {
    integer = '0'
    if (k >= 1) k += 1
  }

  const value = integer.slice(0, MAX_INTEGER_DIGITS) + (hasDot ? `.${decimals.slice(0, MAX_DECIMALS)}` : '')
  return { value, caret: Math.min(k, value.length), overflow }
}

/**
 * Reduce any text to a canonical amount.
 *
 * @param {string} raw
 * @returns {string} `''` when there is no digit or dot in it
 */
export function sanitizeAmount(raw) {
  return sanitizeAmountAt(raw, 0).value
}

/**
 * A canonical amount as it is shown: commas every three integer digits, the
 * decimal part (a trailing dot included) verbatim.
 *
 * @param {string} canonical
 * @returns {string}
 */
export function groupAmount(canonical) {
  const source = typeof canonical === 'string' ? canonical : ''
  const dotAt = source.indexOf('.')
  const integer = dotAt === -1 ? source : source.slice(0, dotAt)
  const rest = dotAt === -1 ? '' : source.slice(dotAt)
  return integer.replace(/\B(?=(\d{3})+$)/g, ',') + rest
}

/**
 * The index in `text` just after its `n`th digit or dot: where a caret that
 * was after `n` significant characters belongs once the commas are back.
 *
 * @param {string} text - a grouped amount
 * @param {number} n
 * @returns {number} `0` for `n <= 0`; `text.length` when `text` has fewer
 *   than `n` digits and dots
 */
export function caretAfterSignificant(text, n) {
  if (!(n > 0)) return 0
  let seen = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (isDigit(ch) || ch === '.') {
      seen += 1
      if (seen === n) return i + 1
    }
  }
  return text.length
}

/**
 * Work out what one edit of the grouped field means.
 *
 * - A keystroke that would not fit is refused whole: a thirteenth integer
 *   digit, a third decimal wherever in the decimals it was typed, and a
 *   second dot. Nothing is pushed off the end, and a typed dot never moves
 *   the decimal point.
 * - Deleting a comma deletes a digit instead: the one before it for
 *   backspace, the one after it for the Delete key.
 * - Anything else (a paste, a replaced selection) is sanitised, cutting what
 *   does not fit.
 *
 * @param {string} prevText - the grouped text before the edit
 * @param {string} nextText - what the field holds after it
 * @param {number} caret - the caret in `nextText`
 * @param {{forward?: boolean}} [options] - `forward` for the Delete key
 * @returns {{value: string, text: string, caret: number}} the canonical
 *   value to store, the grouped text to show, and the caret to restore in it
 */
export function applyAmountEdit(prevText, nextText, caret, { forward = false } = {}) {
  const prevCanon = sanitizeAmount(prevText)
  let s = sanitizeAmountAt(nextText, caret)

  if (nextText.length === prevText.length + 1 && (s.overflow || nextText.split('.').length > 2)) {
    return { value: prevCanon, text: prevText, caret: Math.max(0, caret - 1) }
  }

  if (s.value === prevCanon && nextText.length < prevText.length) {
    // Only a separator went. Take the digit the key was aimed at.
    const at = forward ? s.caret : s.caret - 1
    const without = at >= 0 ? s.value.slice(0, at) + s.value.slice(at + 1) : s.value
    s = sanitizeAmountAt(without, Math.max(0, at))
  }

  const text = groupAmount(s.value)
  return { value: s.value, text, caret: caretAfterSignificant(text, s.caret) }
}
