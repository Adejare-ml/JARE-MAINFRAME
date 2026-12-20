import { useCallback, useEffect, useRef, useState } from 'react'
import PageHeader from '../components/ui/PageHeader'
import Panel from '../components/ui/Panel'
import ListRow, { ListRows } from '../components/ui/ListRow'
import { Input } from '../components/ui/Field'
import Button from '../components/ui/Button'
import EmptyState from '../components/ui/EmptyState'
import ErrorState from '../components/ui/ErrorState'
import Skeleton from '../components/ui/Skeleton'
import StatusDot from '../components/ui/StatusDot'
import Icon from '../components/ui/Icon'
import Explanation from '../components/learn/Explanation'
import Videos from '../components/learn/Videos'
import { askLearn, loadRecent } from '../components/learn/api'
import { checkTopic, TOPIC_LIMITS } from '../lib/learn/topic'
import { hasColumn } from '../lib/schema'

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Lagos' })

function Loading({ topic }) {
  return (
    <div className="space-y-3" aria-busy="true">
      <p role="status" className="text-body-sm text-muted">
        Writing a way into "{topic}" and looking for short series. This can take up to a minute.
      </p>
      <Panel label="Explanation">
        <div className="space-y-3">
          <Skeleton className="h-6 w-2/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-20 w-full" />
        </div>
      </Panel>
      <Panel label="Watch" flush>
        <div className="p-3 space-y-3">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </Panel>
    </div>
  )
}

/**
 * Learn: a topic in, a way to understand it and four or five short video
 * series out (the learn edge function; README, "Learning"). Recent topics
 * come from learning_topics (059) and open without a call.
 */
export default function Learn() {
  const [text, setText] = useState('')
  const [inputError, setInputError] = useState(null)
  const [pending, setPending] = useState(null) // { topic, refresh }
  const [result, setResult] = useState(null)
  const [failure, setFailure] = useState(null) // { topic, message }
  const [recent, setRecent] = useState([])
  const [recentState, setRecentState] = useState('loading') // loading | ready | failed
  const [recentError, setRecentError] = useState(null)
  const resultRef = useRef(null)
  const asking = useRef(0)

  const refreshRecent = useCallback(async () => {
    setRecentState('loading')
    try {
      setRecent(await loadRecent())
      setRecentState('ready')
    } catch (err) {
      setRecentError(err?.message || null)
      setRecentState('failed')
    }
  }, [])

  useEffect(() => {
    // Loading the list on mount is this effect's whole job.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refreshRecent()
  }, [refreshRecent])

  const ask = async (raw, { refresh = false } = {}) => {
    const checked = checkTopic(raw)
    if (!checked.ok) {
      setInputError(checked.reason)
      return
    }
    setInputError(null)
    setFailure(null)
    if (!refresh) setResult(null)
    setText(checked.topic)
    setPending({ topic: checked.topic, refresh })
    const ticket = ++asking.current
    try {
      const data = await askLearn(checked.topic, { refresh })
      if (ticket !== asking.current) return
      setResult(data)
      if (data.saved) {
        setRecent((list) => [{ id: data.key, result: { ...data, cached: true } }, ...list.filter((r) => r.result.key !== data.key)].slice(0, 8))
      }
      requestAnimationFrame(() => resultRef.current?.scrollIntoView?.({ block: 'start' }))
    } catch (err) {
      if (ticket !== asking.current) return
      setFailure({ topic: checked.topic, message: err?.message || 'Something went wrong. Try again in a minute.' })
    } finally {
      if (ticket === asking.current) setPending(null)
    }
  }

  const submit = (e) => {
    e.preventDefault()
    if (!pending) ask(text)
  }

  const open = (r) => {
    setFailure(null)
    setInputError(null)
    setText(r.topic)
    setResult(r)
    requestAnimationFrame(() => resultRef.current?.scrollIntoView?.({ block: 'start' }))
  }

  const busy = Boolean(pending)
  const showRecent = !result && !busy && !failure

  return (
    <div className="space-y-3 pb-6">
      <PageHeader title="Learn" meta="Explanation, then short series" />

      <Panel label="Topic">
        <form onSubmit={submit} className="space-y-3" role="search">
          <Input
            aria-label="Topic to learn"
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            maxLength={TOPIC_LIMITS.max + 20}
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              if (inputError) setInputError(null)
            }}
            placeholder="e.g. attention in transformers"
            error={inputError}
            hint={inputError ? undefined : 'A way to understand it, then 4 to 5 well-reviewed series in short parts.'}
          />
          <Button type="submit" icon="search" loading={busy && !pending?.refresh} disabled={busy || !text.trim()} full>
            {busy && !pending?.refresh ? 'Working on it' : 'Explain and find videos'}
          </Button>
        </form>
      </Panel>

      <div ref={resultRef} className="space-y-3 scroll-mt-4">
        {busy && !pending.refresh && <Loading topic={pending.topic} />}

        {failure && (
          <Panel label="No answer" tone="danger">
            <div className="space-y-3">
              <p role="alert" className="flex items-start gap-2 text-body-sm text-foreground">
                <StatusDot status="danger" className="mt-1.5" />
                <span>{failure.message}</span>
              </p>
              <Button variant="secondary" icon="refresh" onClick={() => ask(failure.topic)} disabled={busy}>
                Try again
              </Button>
            </div>
          </Panel>
        )}

        {result && (
          <>
            <Explanation result={result} refreshing={busy && pending?.refresh} onRefresh={() => ask(result.topic, { refresh: true })} />
            <Videos videos={result.videos} />
            {result.explanation?.next?.length > 0 && (
              <Panel label="Learn next" flush>
                <ListRows label="Learn next">
                  {result.explanation.next.map((n) => (
                    <ListRow
                      key={n}
                      onClick={() => ask(n)}
                      leading={<Icon name="book" size={20} className="text-muted" />}
                      title={n}
                      trailing={<Icon name="chevR" size={20} className="text-muted" />}
                      label={`Learn ${n}`}
                    />
                  ))}
                </ListRows>
              </Panel>
            )}
          </>
        )}
      </div>

      {showRecent && recentState === 'failed' && <ErrorState message={recentError ? `Recent topics did not load: ${recentError}` : undefined} onRetry={refreshRecent} />}

      {showRecent && recentState === 'loading' && (
        <Panel label="Recent" flush>
          <div className="p-3 space-y-3">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        </Panel>
      )}

      {showRecent && recentState === 'ready' && (
        <Panel label="Recent" meta={recent.length ? `${recent.length}` : undefined} flush>
          {recent.length ? (
            <ListRows label="Recent topics">
              {recent.map(({ id, result: r }) => (
                <ListRow
                  key={id}
                  onClick={() => open(r)}
                  title={r.topic}
                  subtitle={r.videos?.source === 'youtube' ? `${r.videos.items?.length || 0} series picked` : 'Searches only'}
                  meta={r.createdAt ? DAY.format(new Date(r.createdAt)) : undefined}
                  trailing={<Icon name="chevR" size={20} className="text-muted" />}
                />
              ))}
            </ListRows>
          ) : (
            <EmptyState
              title="Nothing learned here yet"
              message={
                hasColumn('learning_topics.topic_key')
                  ? 'Type a topic above. Each one is kept here for 30 days, so opening it again costs nothing.'
                  : 'Type a topic above. Recent topics appear here once migration 059 has been run.'
              }
            />
          )}
        </Panel>
      )}
    </div>
  )
}
