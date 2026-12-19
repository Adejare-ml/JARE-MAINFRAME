import { describe, it, expect } from 'vitest'
import {
  MAX_INTEGER_DIGITS,
  MAX_DECIMALS,
  sanitizeAmountAt,
  sanitizeAmount,
  groupAmount,
  caretAfterSignificant,
  applyAmountEdit,
} from '../src/lib/amountInput.js'

describe('limits', () => {
  it('are twelve integer digits and two decimals', () => {
    expect(MAX_INTEGER_DIGITS).toBe(12)
    expect(MAX_DECIMALS).toBe(2)
  })
})

describe('sanitizeAmount', () => {
  it('keeps digits and the first dot, strips leading zeros, truncates decimals', () => {
    expect(sanitizeAmount('')).toBe('')
    expect(sanitizeAmount('007')).toBe('7')
    expect(sanitizeAmount('.5')).toBe('0.5')
    expect(sanitizeAmount('12.')).toBe('12.')
    expect(sanitizeAmount('1,234.567')).toBe('1234.56')
    expect(sanitizeAmount('1.2.3')).toBe('1.23')
    expect(sanitizeAmount('abc')).toBe('')
    expect(sanitizeAmount('00')).toBe('0')
  })

  it('is the value sanitizeAmountAt gives, and leaves a canonical string alone', () => {
    for (const raw of ['', '0', '0.', '0.5', '0.50', '12.', '1234.56', '123456789012.34']) {
      expect(sanitizeAmount(raw)).toBe(raw)
      expect(sanitizeAmountAt(raw, 0).value).toBe(raw)
    }
    expect(sanitizeAmount('₦1,234.50')).toBe('1234.50')
    expect(sanitizeAmount('.')).toBe('0.')
    expect(sanitizeAmount('000.5')).toBe('0.5')
    expect(sanitizeAmount('-12')).toBe('12')
    // Twelve integer digits at most; the rest are cut, the decimals kept.
    expect(sanitizeAmount('1234567890123.4')).toBe('123456789012.4')
  })
})

describe('groupAmount', () => {
  it('puts commas every three integer digits and leaves the decimals verbatim', () => {
    expect(groupAmount('1234567.5')).toBe('1,234,567.5')
    expect(groupAmount('12.')).toBe('12.')
    expect(groupAmount('0.50')).toBe('0.50')
    expect(groupAmount('')).toBe('')
  })

  it('groups from the right at every length', () => {
    expect(groupAmount('1')).toBe('1')
    expect(groupAmount('123')).toBe('123')
    expect(groupAmount('1234')).toBe('1,234')
    expect(groupAmount('123456')).toBe('123,456')
    expect(groupAmount('1250000')).toBe('1,250,000')
    expect(groupAmount('123456789012.34')).toBe('123,456,789,012.34')
    expect(groupAmount('1000.')).toBe('1,000.')
  })
})

describe('sanitizeAmountAt', () => {
  it('keeps the caret after the same character', () => {
    // Stripped commas: "1,2|34" is after the second kept character.
    expect(sanitizeAmountAt('1,234', 3)).toEqual({ value: '1234', caret: 2, overflow: false })
    expect(sanitizeAmountAt('1,234', 2)).toEqual({ value: '1234', caret: 1, overflow: false })
    expect(sanitizeAmountAt('1,234', 0)).toEqual({ value: '1234', caret: 0, overflow: false })
    expect(sanitizeAmountAt('1,234.5', 7)).toEqual({ value: '1234.5', caret: 6, overflow: false })
    expect(sanitizeAmountAt('₦1,234', 4)).toEqual({ value: '1234', caret: 2, overflow: false })

    // Stripped leading zeros: the caret moves left with them, never below zero.
    expect(sanitizeAmountAt('007', 3)).toEqual({ value: '7', caret: 1, overflow: false })
    expect(sanitizeAmountAt('007', 2)).toEqual({ value: '7', caret: 0, overflow: false })
    expect(sanitizeAmountAt('007', 1)).toEqual({ value: '7', caret: 0, overflow: false })
    expect(sanitizeAmountAt('0012', 3)).toEqual({ value: '12', caret: 1, overflow: false })
    expect(sanitizeAmountAt('00', 2)).toEqual({ value: '0', caret: 1, overflow: false })
    expect(sanitizeAmountAt('00', 0)).toEqual({ value: '0', caret: 0, overflow: false })

    // An inserted leading zero: a caret after the dot stays after the dot.
    expect(sanitizeAmountAt('.5', 1)).toEqual({ value: '0.5', caret: 2, overflow: false })
    expect(sanitizeAmountAt('.5', 2)).toEqual({ value: '0.5', caret: 3, overflow: false })
    expect(sanitizeAmountAt('.5', 0)).toEqual({ value: '0.5', caret: 0, overflow: false })
    expect(sanitizeAmountAt('.', 1)).toEqual({ value: '0.', caret: 2, overflow: false })
  })

  it('keeps the caret inside the value', () => {
    expect(sanitizeAmountAt('12', 99)).toEqual({ value: '12', caret: 2, overflow: false })
    expect(sanitizeAmountAt('1.2345', 6)).toEqual({ value: '1.23', caret: 4, overflow: true })
    expect(sanitizeAmountAt('', 3)).toEqual({ value: '', caret: 0, overflow: false })
    expect(sanitizeAmountAt('abc', 3)).toEqual({ value: '', caret: 0, overflow: false })
  })

  it('reports overflow before truncating', () => {
    expect(sanitizeAmountAt('123456789012', 0).overflow).toBe(false)
    expect(sanitizeAmountAt('123456789012.34', 0).overflow).toBe(false)

    const thirteen = sanitizeAmountAt('1234567890123', 0)
    expect(thirteen.overflow).toBe(true)
    expect(thirteen.value).toBe('123456789012')

    const threeDecimals = sanitizeAmountAt('1.234', 0)
    expect(threeDecimals.overflow).toBe(true)
    expect(threeDecimals.value).toBe('1.23')

    // A later dot is dropped, and its digits then count as decimals.
    expect(sanitizeAmountAt('1.2.3', 0)).toEqual({ value: '1.23', caret: 0, overflow: false })
    expect(sanitizeAmountAt('1.2.34', 0).overflow).toBe(true)
  })
})

describe('caretAfterSignificant', () => {
  it('counts digits and dots only', () => {
    const text = '1,234.5'
    expect(caretAfterSignificant(text, 0)).toBe(0)
    expect(caretAfterSignificant(text, -2)).toBe(0)
    expect(caretAfterSignificant(text, 1)).toBe(1)
    expect(caretAfterSignificant(text, 2)).toBe(3)
    expect(caretAfterSignificant(text, 4)).toBe(5)
    expect(caretAfterSignificant(text, 5)).toBe(6)
    expect(caretAfterSignificant(text, 6)).toBe(7)
    expect(caretAfterSignificant(text, 7)).toBe(7)
    expect(caretAfterSignificant(text, 99)).toBe(7)
    expect(caretAfterSignificant('', 1)).toBe(0)
    expect(caretAfterSignificant('12,345', 5)).toBe(6)
  })
})

describe('applyAmountEdit', () => {
  it('appends a digit at the end', () => {
    expect(applyAmountEdit('1,234', '1,2345', 6)).toEqual({ value: '12345', text: '12,345', caret: 6 })
    expect(applyAmountEdit('', '7', 1)).toEqual({ value: '7', text: '7', caret: 1 })
    expect(applyAmountEdit('999', '9990', 4)).toEqual({ value: '9990', text: '9,990', caret: 5 })
    expect(applyAmountEdit('12.', '12.5', 4)).toEqual({ value: '12.5', text: '12.5', caret: 4 })
  })

  it('inserts in the middle and keeps the caret after the typed digit', () => {
    // "1,2|34" with 9 typed.
    expect(applyAmountEdit('1,234', '1,2934', 4)).toEqual({ value: '12934', text: '12,934', caret: 4 })
    // "1|,234" with 5 typed: the caret lands before the comma that moved in.
    expect(applyAmountEdit('1,234', '15,234', 2)).toEqual({ value: '15234', text: '15,234', caret: 2 })
    // "|234" with 1 typed: a comma appears after the typed digit.
    expect(applyAmountEdit('234', '1234', 1)).toEqual({ value: '1234', text: '1,234', caret: 1 })
    // "12,3|45" with 6 typed: the comma before the caret moves.
    expect(applyAmountEdit('12,345', '12,3645', 5)).toEqual({ value: '123645', text: '123,645', caret: 5 })
  })

  it('backspace over a comma deletes the digit before it', () => {
    // "1,|234": the comma goes, and the 1 with it.
    expect(applyAmountEdit('1,234', '1234', 1)).toEqual({ value: '234', text: '234', caret: 0 })
    // "1,234,|567": the 4 goes.
    expect(applyAmountEdit('1,234,567', '1,234567', 5)).toEqual({ value: '123567', text: '123,567', caret: 3 })
    // "1,|000": what is left is a single zero.
    expect(applyAmountEdit('1,000', '1000', 1)).toEqual({ value: '0', text: '0', caret: 0 })
  })

  it('forward delete over a comma deletes the digit after it', () => {
    // "1|,234": the comma goes, and the 2 with it.
    expect(applyAmountEdit('1,234', '1234', 1, { forward: true })).toEqual({ value: '134', text: '134', caret: 1 })
    // "1,234|,567": the 5 goes.
    expect(applyAmountEdit('1,234,567', '1,234567', 5, { forward: true })).toEqual({
      value: '123467',
      text: '123,467',
      caret: 5,
    })
  })

  it('backspace at the end removes the last digit', () => {
    expect(applyAmountEdit('1,234', '1,23', 4)).toEqual({ value: '123', text: '123', caret: 3 })
    expect(applyAmountEdit('12.5', '12.', 3)).toEqual({ value: '12.', text: '12.', caret: 3 })
    expect(applyAmountEdit('12.', '12', 2)).toEqual({ value: '12', text: '12', caret: 2 })
    expect(applyAmountEdit('7', '', 0)).toEqual({ value: '', text: '', caret: 0 })
  })

  it('typing a dot first gives 0. with the caret after it', () => {
    expect(applyAmountEdit('', '.', 1)).toEqual({ value: '0.', text: '0.', caret: 2 })
    expect(applyAmountEdit('0.', '0.5', 3)).toEqual({ value: '0.5', text: '0.5', caret: 3 })
  })

  it('refuses a thirteenth integer digit', () => {
    const full = '123,456,789,012'
    expect(applyAmountEdit(full, `${full}3`, 16)).toEqual({ value: '123456789012', text: full, caret: 15 })
    // In the middle too: nothing is pushed off the end.
    expect(applyAmountEdit(full, '1239,456,789,012', 4)).toEqual({ value: '123456789012', text: full, caret: 3 })
    // Decimals can still be typed after a full integer part.
    expect(applyAmountEdit(full, `${full}.`, 16)).toEqual({ value: '123456789012.', text: `${full}.`, caret: 16 })
  })

  it('refuses a third decimal at the end', () => {
    expect(applyAmountEdit('12.34', '12.345', 6)).toEqual({ value: '12.34', text: '12.34', caret: 5 })
    expect(applyAmountEdit('1,234.50', '1,234.509', 9)).toEqual({ value: '1234.50', text: '1,234.50', caret: 8 })
  })

  it('refuses a third decimal typed mid-decimals', () => {
    // "12.|34" with 9 typed: the 4 is not pushed out.
    expect(applyAmountEdit('12.34', '12.934', 4)).toEqual({ value: '12.34', text: '12.34', caret: 3 })
    expect(applyAmountEdit('12.34', '12.394', 5)).toEqual({ value: '12.34', text: '12.34', caret: 4 })
  })

  it('refuses a second dot before or after the first', () => {
    expect(applyAmountEdit('12.5', '1.2.5', 2)).toEqual({ value: '12.5', text: '12.5', caret: 1 })
    expect(applyAmountEdit('12.5', '12.5.', 5)).toEqual({ value: '12.5', text: '12.5', caret: 4 })
    expect(applyAmountEdit('12.5', '12..5', 4)).toEqual({ value: '12.5', text: '12.5', caret: 3 })
    expect(applyAmountEdit('12.5', '.12.5', 1)).toEqual({ value: '12.5', text: '12.5', caret: 0 })
  })

  it('strips leading zeros and keeps the caret in range', () => {
    // "0" then 5: the zero goes and the caret is after the 5.
    expect(applyAmountEdit('0', '05', 2)).toEqual({ value: '5', text: '5', caret: 1 })
    // A zero typed in front of a number is dropped.
    expect(applyAmountEdit('5', '05', 1)).toEqual({ value: '5', text: '5', caret: 0 })
    expect(applyAmountEdit('0', '00', 2)).toEqual({ value: '0', text: '0', caret: 1 })
    // Deleting the leading 1 of 1,005 leaves 5, not 005.
    expect(applyAmountEdit('1,005', ',005', 0)).toEqual({ value: '5', text: '5', caret: 0 })
    // Deleting the 1 of 10.5 keeps a whole part.
    expect(applyAmountEdit('10.5', '0.5', 0)).toEqual({ value: '0.5', text: '0.5', caret: 0 })
    // Deleting the 0 of 0.5 puts it back, with the caret still before the dot.
    expect(applyAmountEdit('0.5', '.5', 0)).toEqual({ value: '0.5', text: '0.5', caret: 0 })
  })

  it('takes a pasted formatted amount, truncating extra decimals', () => {
    expect(applyAmountEdit('', '₦1,234.567', 10)).toEqual({ value: '1234.56', text: '1,234.56', caret: 8 })
    expect(applyAmountEdit('', '₦1,234.50', 9)).toEqual({ value: '1234.50', text: '1,234.50', caret: 8 })
    // Replacing a selection: the old text has no say.
    expect(applyAmountEdit('99', '2,500,000.00', 12)).toEqual({ value: '2500000.00', text: '2,500,000.00', caret: 12 })
    expect(applyAmountEdit('1,234', 'N 5000 only', 11)).toEqual({ value: '5000', text: '5,000', caret: 5 })
  })

  it('ignores a typed character that is not part of an amount', () => {
    expect(applyAmountEdit('1,234', '1,2a34', 4)).toEqual({ value: '1234', text: '1,234', caret: 3 })
    expect(applyAmountEdit('1,234', '1,234,', 6)).toEqual({ value: '1234', text: '1,234', caret: 5 })
    expect(applyAmountEdit('', '-', 1)).toEqual({ value: '', text: '', caret: 0 })
  })

  it('clearing gives the empty string', () => {
    expect(applyAmountEdit('1,234', '', 0)).toEqual({ value: '', text: '', caret: 0 })
    expect(applyAmountEdit('0.50', '', 0)).toEqual({ value: '', text: '', caret: 0 })
  })

  it('always returns a canonical value that round-trips through the grouped text', () => {
    let text = ''
    for (const key of '1250000.5') {
      const r = applyAmountEdit(text, text + key, text.length + 1)
      expect(sanitizeAmount(r.text)).toBe(r.value)
      expect(groupAmount(r.value)).toBe(r.text)
      expect(r.caret).toBe(r.text.length)
      text = r.text
    }
    expect(text).toBe('1,250,000.5')
    expect(parseFloat(sanitizeAmount(text))).toBe(1250000.5)
  })
})
