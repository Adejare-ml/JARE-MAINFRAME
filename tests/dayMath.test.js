import { describe, it, expect } from 'vitest'
import {
  isYmd,
  dayNumber,
  ymdFromDayNumber,
  addDays,
  diffDays,
  monthEnd,
  addMonthsClamped,
  eachDay,
  ymdAtOffset,
  formatDay,
  shortDay,
  monthName,
} from '../src/lib/dayMath.js'

describe('dayNumber and ymdFromDayNumber', () => {
  it('counts days from the epoch', () => {
    expect(dayNumber('1970-01-01')).toBe(0)
    expect(dayNumber('1970-01-02')).toBe(1)
    expect(dayNumber('1969-12-31')).toBe(-1)
    expect(dayNumber('2026-12-18')).toBe(Date.UTC(2026, 11, 18) / 86400000)
  })

  it('round trips, a leap day included', () => {
    for (const ymd of ['2026-12-18', '2028-02-29', '2027-01-01', '2000-02-29', '1999-12-31', '2026-03-01']) {
      expect(ymdFromDayNumber(dayNumber(ymd))).toBe(ymd)
    }
  })

  it('round trips every day across a leap year and a common one', () => {
    let n = dayNumber('2027-01-01')
    const end = dayNumber('2028-12-31')
    let seen = 0
    for (; n <= end; n++) {
      const ymd = ymdFromDayNumber(n)
      expect(isYmd(ymd)).toBe(true)
      expect(dayNumber(ymd)).toBe(n)
      seen++
    }
    expect(seen).toBe(365 + 366)
  })

  it('gives NaN for a string that is not a real date', () => {
    for (const junk of ['', 'junk', '2026-13-01', '2026-02-30', '2027-02-29', '2026-1-5', '2026-12-18T00:00:00', ' 2026-12-18', null, undefined, 20261218, {}]) {
      expect(dayNumber(junk)).toBeNaN()
      expect(isYmd(junk)).toBe(false)
    }
  })

  it('accepts real dates only in the strict form', () => {
    expect(isYmd('2026-12-18')).toBe(true)
    expect(isYmd('2028-02-29')).toBe(true)
    expect(isYmd('2026-12-31')).toBe(true)
    expect(isYmd('2026-04-31')).toBe(false)
    expect(isYmd('2026-00-10')).toBe(false)
    expect(isYmd('2026-10-00')).toBe(false)
  })

  it('gives null for a day number that is not one', () => {
    expect(ymdFromDayNumber(NaN)).toBeNull()
    expect(ymdFromDayNumber(Infinity)).toBeNull()
    expect(ymdFromDayNumber('x')).toBeNull()
  })
})

describe('addDays and diffDays', () => {
  it('crosses a year end', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31')
  })

  it('crosses a leap day', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays('2028-02-28', 2)).toBe('2028-03-01')
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01')
  })

  it('adding nothing returns the same day', () => {
    expect(addDays('2026-12-18', 0)).toBe('2026-12-18')
  })

  it('gives null for a date it cannot read', () => {
    expect(addDays('junk', 1)).toBeNull()
    expect(addDays('2026-12-18', NaN)).toBeNull()
  })

  it('diffDays is b minus a', () => {
    expect(diffDays('2026-12-18', '2026-12-27')).toBe(9)
    expect(diffDays('2026-12-27', '2026-12-18')).toBe(-9)
    expect(diffDays('2026-12-18', '2026-12-18')).toBe(0)
    expect(diffDays('2026-12-18', '2027-01-03')).toBe(16)
  })

  it('diffDays is NaN when either date is junk', () => {
    expect(diffDays('junk', '2026-12-18')).toBeNaN()
    expect(diffDays('2026-12-18', null)).toBeNaN()
  })

  it('does not depend on the local time zone or daylight saving', () => {
    // 29 March 2026 is a 23-hour day in Europe; whole-day arithmetic must not notice.
    expect(diffDays('2026-03-28', '2026-03-30')).toBe(2)
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30')
  })
})

describe('monthEnd', () => {
  it('December', () => {
    expect(monthEnd('2026-12-18')).toBe('2026-12-31')
  })

  it('February in a leap year and a common one', () => {
    expect(monthEnd('2028-02-10')).toBe('2028-02-29')
    expect(monthEnd('2027-02-10')).toBe('2027-02-28')
    expect(monthEnd('2100-02-01')).toBe('2100-02-28')
    expect(monthEnd('2000-02-01')).toBe('2000-02-29')
  })

  it('a thirty-day month, and the last day itself', () => {
    expect(monthEnd('2026-11-01')).toBe('2026-11-30')
    expect(monthEnd('2026-11-30')).toBe('2026-11-30')
  })

  it('gives null for junk', () => {
    expect(monthEnd('junk')).toBeNull()
  })
})

describe('addMonthsClamped', () => {
  it('clamps to the length of the target month', () => {
    expect(addMonthsClamped('2027-01-31', 1)).toBe('2027-02-28')
    expect(addMonthsClamped('2028-01-31', 1)).toBe('2028-02-29')
    expect(addMonthsClamped('2026-03-31', 1)).toBe('2026-04-30')
  })

  it('takes a day of month of its own', () => {
    expect(addMonthsClamped('2026-11-27', 1, 31)).toBe('2026-12-31')
    expect(addMonthsClamped('2027-02-28', 1, 31)).toBe('2027-03-31')
    expect(addMonthsClamped('2026-12-28', 0, 25)).toBe('2026-12-25')
  })

  it('crosses a year in both directions', () => {
    expect(addMonthsClamped('2026-12-28', 1)).toBe('2027-01-28')
    expect(addMonthsClamped('2027-01-15', -1)).toBe('2026-12-15')
    expect(addMonthsClamped('2026-12-28', 14)).toBe('2028-02-28')
    expect(addMonthsClamped('2026-03-31', -13)).toBe('2025-02-28')
  })

  it('zero months keeps the day', () => {
    expect(addMonthsClamped('2026-12-18', 0)).toBe('2026-12-18')
  })

  it('gives null for junk', () => {
    expect(addMonthsClamped('junk', 1)).toBeNull()
  })
})

describe('eachDay', () => {
  it('is inclusive of both ends', () => {
    expect(eachDay('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'])
    expect(eachDay('2026-12-18', '2026-12-18')).toEqual(['2026-12-18'])
  })

  it('is empty when the range is reversed or unreadable', () => {
    expect(eachDay('2026-12-19', '2026-12-18')).toEqual([])
    expect(eachDay('junk', '2026-12-18')).toEqual([])
    expect(eachDay('2026-12-18', null)).toEqual([])
  })

  it('is capped at 400 days', () => {
    const days = eachDay('2020-01-01', '2026-12-18')
    expect(days).toHaveLength(400)
    expect(days[0]).toBe('2020-01-01')
    expect(days[399]).toBe(addDays('2020-01-01', 399))
  })
})

describe('ymdAtOffset', () => {
  it('reads an instant at a fixed offset from UTC', () => {
    expect(ymdAtOffset('2026-12-18T23:30:00Z', 60)).toBe('2026-12-19')
    expect(ymdAtOffset('2026-12-18T23:30:00Z', 0)).toBe('2026-12-18')
    expect(ymdAtOffset('2026-12-18T22:59:59Z', 60)).toBe('2026-12-18')
    expect(ymdAtOffset('2026-12-19T00:30:00+00:00', -60)).toBe('2026-12-18')
    expect(ymdAtOffset('2026-12-19T10:00:00.123456+00:00', 60)).toBe('2026-12-19')
  })

  it('gives null for junk', () => {
    for (const junk of ['junk', '', null, undefined, 5, '5', {}]) {
      expect(ymdAtOffset(junk, 60)).toBeNull()
    }
  })
})

describe('formatDay, shortDay and monthName', () => {
  it('formats from fixed tables', () => {
    expect(formatDay('2026-12-26')).toBe('Sat 26 Dec')
    expect(formatDay('2026-12-27')).toBe('Sun 27 Dec')
    expect(formatDay('2027-01-03')).toBe('Sun 3 Jan')
    expect(formatDay('1970-01-01')).toBe('Thu 1 Jan')
    expect(formatDay('2028-02-29')).toBe('Tue 29 Feb')
    expect(shortDay('2026-12-26')).toBe('26 Dec')
    expect(shortDay('2026-09-05')).toBe('5 Sep')
    expect(monthName('2026-12-26')).toBe('December')
    expect(monthName('2026-01-01')).toBe('January')
  })

  it('gives an empty string for junk', () => {
    expect(formatDay('junk')).toBe('')
    expect(shortDay(null)).toBe('')
    expect(monthName(undefined)).toBe('')
  })
})
