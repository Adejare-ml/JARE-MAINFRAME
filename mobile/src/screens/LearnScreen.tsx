import React, { useState } from 'react'
import { Linking, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { checkTopic } from '@jare/core/learn/topic.js'
import { useApp } from '../context/AppContext'
import { useTheme } from '../theme/ThemeContext'
import { RADIUS, SPACING, TYPE_SCALE } from '../theme/tokens'
import { Panel } from '../components/ui/Panel'
import { Button } from '../components/ui/Button'
import { ListRow } from '../components/ui/ListRow'
import { callLearn } from '../lib/broker'

export function LearnScreen() {
  const { palette } = useTheme()
  const { data, refresh } = useApp()
  const [query, setQuery] = useState('')
  const [activeTopic, setActiveTopic] = useState<any | null>(data.learningTopics[0] || null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const handleAsk = async () => {
    const check = checkTopic(query)
    if (!check.ok) {
      setError(check.reason || 'Enter 2 to 120 characters.')
      return
    }
    setBusy(true)
    setError(null)
    const res = await callLearn(check.topic)
    setBusy(false)
    if (res.ok && res.data) {
      setActiveTopic(res.data)
      setQuery('')
      refresh().catch(() => {})
    } else {
      setError(res.reason || 'Could not load topic (offline or function unavailable).')
    }
  }

  return (
    <ScrollView style={[styles.root, { backgroundColor: palette.background }]} contentContainerStyle={styles.content}>
      <Panel label="Learn a Topic">
        <View style={styles.stack}>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="e.g. Nigerian treasury bills, SQLite WAL"
            placeholderTextColor={palette.hint}
            style={[styles.input, { color: palette.foreground, backgroundColor: palette.surface2, borderColor: palette.border }]}
          />
          {error ? <Text style={[styles.err, { color: palette.danger }]}>{error}</Text> : null}
          <Button title="Explain & Find Videos" onPress={handleAsk} loading={busy} />
        </View>
      </Panel>

      {activeTopic ? (
        <Panel label={activeTopic.topic || 'Topic Explanation'} meta={activeTopic.explanation_source || 'cached'}>
          <Text style={[styles.body, { color: palette.foreground }]}>
            {typeof activeTopic.explanation === 'string'
              ? activeTopic.explanation
              : activeTopic.explanation?.summary || JSON.stringify(activeTopic.explanation, null, 2)}
          </Text>
          {Array.isArray(activeTopic.videos?.items) && activeTopic.videos.items.length > 0 ? (
            <View style={styles.vids}>
              {activeTopic.videos.items.slice(0, 4).map((v: any, idx: number) => (
                <ListRow
                  key={v.url || idx}
                  title={v.title || 'Watch Video'}
                  subtitle={v.channel || v.url}
                  onPress={() => v.url && Linking.openURL(v.url)}
                  last={idx === Math.min(activeTopic.videos.items.length, 4) - 1}
                />
              ))}
            </View>
          ) : null}
        </Panel>
      ) : null}

      <Panel label="Recent Topics (Offline Cache)" meta={`${data.learningTopics.length}`} flush>
        {data.learningTopics.map((t, idx) => (
          <ListRow
            key={t.id || t.topic_key || idx}
            title={t.topic}
            subtitle={t.video_source || 'cached'}
            onPress={() => setActiveTopic(t)}
            last={idx === data.learningTopics.length - 1}
          />
        ))}
        {data.learningTopics.length === 0 ? (
          <Text style={[styles.empty, { color: palette.muted }]}>No cached topics yet.</Text>
        ) : null}
      </Panel>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: SPACING.gutter, gap: SPACING.gap, paddingBottom: 110 },
  stack: { gap: 10 },
  input: {
    ...TYPE_SCALE.body,
    borderWidth: 1,
    borderRadius: RADIUS.control,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  body: { ...TYPE_SCALE.body },
  vids: { marginTop: 12 },
  err: { ...TYPE_SCALE.bodySm },
  empty: { ...TYPE_SCALE.bodySm, padding: SPACING.panelPad },
})
