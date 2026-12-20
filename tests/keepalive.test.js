import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// GitHub switches off a public repository's scheduled workflows after 60
// days without a commit, and keepalive.yml re-enables the ones it lists.
// diet-checkin.yml and prune-meal-photos.yml were added with schedules and
// never listed, so they would have stopped first. This reads the workflow
// files themselves: a new schedule that keepalive does not know about fails
// here, not silently two months later.

const DIR = '.github/workflows'

/** The workflow text with full-line comments removed. */
function source(file) {
  return readFileSync(join(DIR, file), 'utf8')
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n')
}

/** True when the workflow has at least one live cron under `on: schedule:`. */
function isScheduled(text) {
  return /^\s+schedule:\s*$/m.test(text) && /^\s*-\s*cron:\s*['"][^'"]+['"]/m.test(text)
}

/** The quoted file names in keepalive's `const files = [ ... ]`. */
function keptAlive() {
  const text = source('keepalive.yml')
  const list = text.match(/const files = \[([\s\S]*?)\]/)
  if (!list) throw new Error('keepalive.yml has no `const files = [...]` list')
  return [...list[1].matchAll(/'([^']+\.ya?ml)'/g)].map((m) => m[1])
}

const workflows = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f))
const scheduled = workflows.filter((f) => isScheduled(source(f)))

describe('keepalive.yml', () => {
  it('finds the scheduled workflows (the parser is not vacuous)', () => {
    expect(scheduled).toEqual(expect.arrayContaining(['remind.yml', 'backup.yml', 'diet-checkin.yml', 'prune-meal-photos.yml']))
  })

  it('re-enables every scheduled workflow, itself included', () => {
    const missing = scheduled.filter((f) => !keptAlive().includes(f))
    expect(missing).toEqual([])
  })

  it('lists only workflows that exist and still have a schedule', () => {
    const stray = keptAlive().filter((f) => !scheduled.includes(f))
    expect(stray).toEqual([])
  })

  it('reads a commented-out cron as no schedule', () => {
    expect(isScheduled("on:\n  schedule:\n    - cron: '0 5 * * *'\n")).toBe(true)
    expect(isScheduled(source('diet-ollama.yml'))).toBe(false)
    expect(isScheduled(source('snapshot-net-worth.yml'))).toBe(false)
  })
})
