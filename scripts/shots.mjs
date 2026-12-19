#!/usr/bin/env node
/* global document, window, getComputedStyle -- inside page.evaluate, which runs in the browser */
/**
 * Screenshots for the design review: each route at 360 x 740 in dark and
 * light (and OLED on request), against the DEV fixture session
 * (src/dev/fixture.js), so no backend or sign-in is needed.
 *
 *   npm run shots -- <route> [<route>...] [--themes dark,light,oled]
 *                    [--scenario ok|attention|failing|stale|never|offline|nomigration]
 *                    [--out <dir>] [--width 360] [--height 740] [--prefix name]
 *                    [--time HH:MM]   (Lagos clock for the page, default 10:30;
 *                                      use 20:30 to see the evening panels)
 *                    [--scrub 0..1]   (also hover the first scrubbable chart at
 *                                      that fraction of its width and write
 *                                      <route>-<theme>-scrub.png)
 *
 * Writes <out>/<prefix><route>-<theme>.png (the first 740px, what a phone
 * shows) and <route>-<theme>-full.png (the whole page). Starts a Vite dev
 * server on a free port unless SHOTS_URL points at one already running.
 * Also reports horizontal overflow, any text under 12px, and any panel whose
 * content is wider than the panel (a Panel clips, so that never shows up as
 * page overflow).
 *
 * Playwright is not a project dependency: it is resolved from the machine's
 * global install (NODE_PATH), the way CI images and this repo's agents have it.
 */
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import net from 'node:net'

const require = createRequire(import.meta.url)
let playwright
try {
  playwright = require('playwright')
} catch {
  console.error('playwright is not installed globally (npm i -g playwright). It is deliberately not a dependency.')
  process.exit(1)
}

const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
const routes = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')))
if (routes.length === 0) routes.push('/')
const themes = opt('themes', 'dark,light').split(',')
const scenario = opt('scenario', 'ok')
const out = resolve(opt('out', process.env.SHOTS_DIR || 'shots'))
const width = Number(opt('width', 360))
const height = Number(opt('height', 740))
const prefix = opt('prefix', '')
const clock = opt('time', '10:30')
const scrubArg = opt('scrub', null)
const scrub = scrubArg === null ? null : Number(scrubArg)
if (scrub !== null && !(scrub >= 0 && scrub <= 1)) {
  console.error(`--scrub takes a fraction from 0 to 1, not "${scrubArg}"`)
  process.exit(1)
}

/** Today in Lagos at the given HH:MM, as an absolute instant (Lagos is UTC+1, no DST). */
function lagosInstant(hhmm) {
  const [h, m] = hhmm.split(':').map(Number)
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date())
  return new Date(`${today}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+01:00`)
}
mkdirSync(out, { recursive: true })

function freePort() {
  return new Promise((res) => {
    const srv = net.createServer()
    srv.listen(0, () => {
      const { port } = srv.address()
      srv.close(() => res(port))
    })
  })
}

async function startServer() {
  if (process.env.SHOTS_URL) return { url: process.env.SHOTS_URL, stop: () => {} }
  const port = await freePort()
  const child = spawn('npx', ['vite', '--port', String(port), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'] })
  await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error('vite did not start in 30s')), 30000)
    child.stdout.on('data', (d) => {
      if (String(d).includes('Local')) {
        clearTimeout(timer)
        res()
      }
    })
    child.on('exit', (code) => rej(new Error(`vite exited ${code}`)))
  })
  return { url: `http://localhost:${port}`, stop: () => child.kill() }
}

const slug = (route) => (route === '/' ? 'home' : route.replace(/^\//, '').replace(/[^\w-]+/g, '-'))

const server = await startServer()
const browser = await playwright.chromium.launch()
let problems = 0
try {
  for (const route of routes) {
    for (const theme of themes) {
      const context = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: 2,
        timezoneId: 'Africa/Lagos',
        locale: 'en-NG',
      })
      await context.addInitScript(([t]) => {
        localStorage.setItem('theme_mode', t === 'light' ? 'light' : 'dark')
        localStorage.setItem('oled_background', t === 'oled' ? 'true' : 'false')
        localStorage.setItem('zen_mode', 'false')
      }, [theme])
      const page = await context.newPage()
      await page.clock.setFixedTime(lagosInstant(clock))
      page.on('pageerror', (e) => console.warn(`  [pageerror] ${e.message}`))
      const sep = route.includes('?') ? '&' : '?'
      await page.goto(`${server.url}${route}${sep}fixture=${scenario}`, { waitUntil: 'networkidle' })
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(500)
      const name = `${prefix}${slug(route)}-${theme}`
      await page.screenshot({ path: join(out, `${name}.png`) })
      await page.screenshot({ path: join(out, `${name}-full.png`), fullPage: true })

      if (scrub !== null) {
        // A mouse hover scrubs at once (src/lib/timeseries.js scrubReducer).
        const chart = page.locator('[data-timeseries-plot][role="slider"]').first()
        if ((await chart.count()) === 0) {
          console.warn(`  [scrub] no scrubbable chart on ${route}`)
        } else {
          await chart.scrollIntoViewIfNeeded()
          const box = await chart.boundingBox()
          await page.mouse.move(box.x + box.width * scrub, box.y + box.height / 2)
          await page.screenshot({ path: join(out, `${name}-scrub.png`) })
        }
      }

      const report = await page.evaluate(() => {
        const overflow = document.documentElement.scrollWidth > window.innerWidth
        const small = []
        for (const el of document.querySelectorAll('body *')) {
          if (!el.childNodes.length || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue
          const cs = getComputedStyle(el)
          if (cs.display === 'none' || cs.visibility === 'hidden' || el.closest('.sr-only')) continue
          if (parseFloat(cs.fontSize) < 12) small.push(`${el.tagName.toLowerCase()} ${cs.fontSize} "${el.textContent.trim().slice(0, 30)}"`)
        }
        const clipped = [...document.querySelectorAll('section')]
          .filter((s) => s.scrollWidth - s.clientWidth > 1)
          .map((s) => `${s.getAttribute('aria-label') || 'section'} (${s.scrollWidth}px in ${s.clientWidth}px)`)
        return { overflow, scrollWidth: document.documentElement.scrollWidth, small: small.slice(0, 10), clipped }
      })
      const flags = []
      if (report.overflow) flags.push(`horizontal overflow (${report.scrollWidth}px)`)
      if (report.small.length) flags.push(`text under 12px: ${report.small.join('; ')}`)
      if (report.clipped.length) flags.push(`clipped panel: ${report.clipped.join('; ')}`)
      problems += flags.length
      console.log(`${join(out, name)}.png${flags.length ? `  !! ${flags.join(' | ')}` : ''}`)
      await context.close()
    }
  }
} finally {
  await browser.close()
  server.stop()
}
process.exit(problems ? 2 : 0)
