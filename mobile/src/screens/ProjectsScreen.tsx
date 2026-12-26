import React, { useState } from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { filterProjects, milestoneProgress } from '@jare/core/projects.js'
import { useApp } from '../context/AppContext'
import { useTheme } from '../theme/ThemeContext'
import { SPACING, TYPE_SCALE } from '../theme/tokens'
import { Panel } from '../components/ui/Panel'
import { Segmented } from '../components/ui/Segmented'
import { ListRow } from '../components/ui/ListRow'
import { StatusDot } from '../components/ui/StatusDot'

export function ProjectsScreen() {
  const { palette } = useTheme()
  const { data, queueMilestoneToggle } = useApp()
  const [tab, setTab] = useState<'all' | 'active' | 'complete' | 'carried'>('active')

  const projects = filterProjects(data.projects, tab)

  return (
    <ScrollView style={[styles.root, { backgroundColor: palette.background }]} contentContainerStyle={styles.content}>
      <Segmented
        value={tab}
        onChange={setTab}
        options={[
          { value: 'active', label: 'Active' },
          { value: 'all', label: 'All' },
          { value: 'carried', label: 'Carried Over' },
          { value: 'complete', label: 'Complete' },
        ]}
      />

      {projects.map((p) => {
        const ms = data.milestones.filter((m) => m.project_id === p.id)
        const prog = milestoneProgress(ms)
        return (
          <Panel
            key={p.id}
            label={p.name || p.title}
            meta={`${prog.done}/${prog.total} milestones`}
            flush
          >
            {ms.map((m, idx) => (
              <ListRow
                key={m.id}
                title={m.title}
                subtitle={m.due_date ? `Due ${m.due_date}` : undefined}
                trailing={<StatusDot status={m.completed ? 'ok' : 'muted'} label={m.completed ? 'Done' : 'Open'} />}
                onPress={() => queueMilestoneToggle(m)}
                last={idx === ms.length - 1}
              />
            ))}
            {ms.length === 0 ? (
              <Text style={[styles.empty, { color: palette.muted }]}>No milestones added yet.</Text>
            ) : null}
          </Panel>
        )
      })}

      {projects.length === 0 ? (
        <Panel label="Projects">
          <Text style={[styles.empty, { color: palette.muted }]}>No projects match this tab.</Text>
        </Panel>
      ) : null}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: SPACING.gutter, gap: SPACING.gap, paddingBottom: 110 },
  empty: { ...TYPE_SCALE.bodySm, padding: SPACING.panelPad },
})
