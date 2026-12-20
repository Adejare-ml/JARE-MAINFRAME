import { useEffect } from 'react'
import { recoverPhotoReads } from './api'
import { hasColumn } from '../../lib/schema'
import { needsCoach } from '../../lib/diet/coach'

/**
 * Settle photo reads this phone sent and never saw the end of (the sheet
 * closed with the X, the app sent to the background or killed, the signal
 * lost), each time Diet opens and each time the app comes back to the
 * front. A meal that was logged is finished (photo path, verdict, coach)
 * and reported through `onRecovered(meals)`; a photo whose read can no
 * longer be running and logged nothing is deleted. See api.js
 * recoverPhotoReads and src/lib/diet/photoAttempt.js.
 *
 * `onRecovered` should be stable (useCallback). Added Dec 2026.
 */
export default function usePhotoRecovery(lib, onRecovered) {
  const ready = Boolean(lib)
  const settings = lib?.settings ?? null
  useEffect(() => {
    if (!ready) return
    let alive = true
    const run = () =>
      recoverPhotoReads({ settings, coach: needsCoach({ source: 'photo' }) && hasColumn('meal_logs.coach') })
        .then((found) => {
          if (alive && found.length) onRecovered(found)
        })
        .catch(() => {})
    run()
    const onVisible = () => {
      if (document.visibilityState === 'visible') run()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [ready, settings, onRecovered])
}

/** The toast for meals found after their answer was lost. */
export function recoveredMessage(found) {
  const kcal = found.reduce((a, m) => a + (Number(m.kcal) || 0), 0).toLocaleString()
  return found.length === 1
    ? `Your photo meal was logged after all: ${kcal} kcal. It is on Today, once.`
    : `${found.length} photo meals were logged after all: ${kcal} kcal. They are on Today, once each.`
}
