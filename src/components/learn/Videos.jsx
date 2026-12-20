import Panel from '../ui/Panel'
import Icon from '../ui/Icon'
import ListRow, { ListRows } from '../ui/ListRow'
import { panelMeta, partsLine } from '../../lib/learn/videos'

/** A row that opens YouTube in a new tab. ListRow's `to` is for routes inside the app. */
function ExternalRow({ href, label, ...row }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label={label} className="block press-surface">
      <ListRow {...row} trailing={<Icon name="link" size={18} className="text-muted" />} />
    </a>
  )
}

/**
 * Video picks from the YouTube Data API (src/lib/learn/videos.js), or found
 * with Gemini search and checked on YouTube (src/lib/learn/gemini.js), or,
 * with no key or when both failed, plain searches labelled as searches.
 */
export default function Videos({ videos }) {
  const items = videos?.items || []
  const searches = videos?.searches || []
  const meta = panelMeta(videos)
  return (
    <Panel label="Watch" meta={meta} flush>
      {videos?.note && <p className="px-3 py-2 text-body-sm text-muted border-b border-border">{videos.note}</p>}
      <ListRows label="Videos">
        {items.map((v) => (
          <ExternalRow
            key={v.id}
            href={v.url}
            label={`${v.title}, ${v.channel}, opens YouTube`}
            leading={<Icon name="play" size={20} className="text-muted" />}
            title={v.title}
            subtitle={`${v.channel} · ${partsLine(v)}`}
            wrap
            meta={v.why}
          />
        ))}
        {searches.map((s) => (
          <ExternalRow
            key={s.url}
            href={s.url}
            label={`${s.label}, opens YouTube`}
            leading={<Icon name="search" size={20} className="text-muted" />}
            title={/playlists/i.test(s.label) ? 'Search YouTube playlists' : 'Search YouTube for part 1'}
            subtitle={`"${s.label.match(/"(.*)"/)?.[1] ?? ''}". A search, not a pick: check the length first.`}
            wrap
          />
        ))}
      </ListRows>
    </Panel>
  )
}
