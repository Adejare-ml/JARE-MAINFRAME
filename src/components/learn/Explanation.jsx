import Panel from '../ui/Panel'
import Label from '../ui/Label'
import Button from '../ui/Button'
import Marked from './Marked'

const PROVIDER = { nvidia: 'NVIDIA Nemotron', claude: 'Claude Haiku' }
const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Lagos' })

function Section({ label, children }) {
  return (
    <div className="space-y-1.5">
      <Label as="h3">{label}</Label>
      {children}
    </div>
  )
}

/**
 * The explanation, section by section, as text. `onRefresh` asks the
 * function again past the 30-day cache.
 */
export default function Explanation({ result, onRefresh, refreshing }) {
  const e = result.explanation
  const by = PROVIDER[result.provider] || result.model || 'a model'
  const when = result.cached && result.createdAt ? `saved ${DAY.format(new Date(result.createdAt))}` : null
  return (
    <Panel
      label="Explanation"
      meta={[by, when].filter(Boolean).join(' · ')}
    >
      <div className="space-y-4 text-body text-muted">
        <h2 className="text-title text-foreground break-words">{e.title}</h2>
        <Section label="What it is">
          <p><Marked text={e.what_it_is} /></p>
        </Section>
        <Section label="The idea that makes it click">
          <p className="text-foreground"><Marked text={e.click} /></p>
        </Section>
        <Section label="Worked example">
          <p><Marked text={e.example?.setup} /></p>
          <ol className="list-decimal pl-5 space-y-1">
            {(e.example?.steps || []).map((s, i) => (
              <li key={i}><Marked text={s} /></li>
            ))}
          </ol>
          {e.example?.code && (
            <pre className="type-data text-foreground bg-surface-2 border border-border rounded-control p-3 overflow-x-auto max-w-full">
              <code>{e.example.code}</code>
            </pre>
          )}
        </Section>
        <Section label="Common traps">
          <ul className="list-disc pl-5 space-y-1">
            {(e.traps || []).map((t, i) => (
              <li key={i}><Marked text={t} /></li>
            ))}
          </ul>
        </Section>
        <Section label="Quick check">
          <p className="text-foreground"><Marked text={e.check} /></p>
        </Section>
        {onRefresh && result.cached && (
          <Button variant="secondary" size="sm" icon="refresh" loading={refreshing} onClick={onRefresh}>
            Write it again
          </Button>
        )}
      </div>
    </Panel>
  )
}
