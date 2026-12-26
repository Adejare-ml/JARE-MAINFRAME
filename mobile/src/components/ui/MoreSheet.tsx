import React from 'react'
import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useTheme } from '../../theme/ThemeContext'
import { RADIUS, SPACING, TYPE_SCALE } from '../../theme/tokens'
import { Button } from './Button'
import { ListRow } from './ListRow'

export type MoreRoute = 'Diet' | 'Learn' | 'Debts' | 'Projects' | 'Repairs' | 'Ask' | 'Settings'

const MORE_ROWS: Array<{ route: MoreRoute; title: string; subtitle: string }> = [
  { route: 'Diet', title: 'Diet', subtitle: 'Meals, camera logging, weight & targets' },
  { route: 'Learn', title: 'Learn', subtitle: 'Topic explanations & 30-day offline cache' },
  { route: 'Debts', title: 'Debts', subtitle: 'I owe, owed to me, Ajo/Esusu & payoff planner' },
  { route: 'Projects', title: 'Projects', subtitle: 'Active projects & milestone checklists' },
  { route: 'Repairs', title: 'Repairs', subtitle: 'Maintenance items, cost & status' },
  { route: 'Ask', title: 'Ask', subtitle: 'Instant local queries & AI Q&A' },
  { route: 'Settings', title: 'Settings', subtitle: 'Theme, biometrics, SMS capture, outbox & CI' },
]

export function MoreSheet({
  visible,
  onClose,
  onSelect,
}: {
  visible: boolean
  onClose: () => void
  onSelect: (route: MoreRoute) => void
}) {
  const { palette } = useTheme()

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: palette.card, borderColor: palette.border }]}>
          <View style={styles.handle} />
          <View style={[styles.head, { borderBottomColor: palette.border }]}>
            <Text style={[styles.title, { color: palette.foreground }]}>More Modules</Text>
            <Button title="Close" variant="ghost" size="sm" onPress={onClose} />
          </View>
          <ScrollView contentContainerStyle={styles.list}>
            {MORE_ROWS.map((row, idx) => (
              <ListRow
                key={row.route}
                title={row.title}
                subtitle={row.subtitle}
                onPress={() => {
                  onClose()
                  onSelect(row.route)
                }}
                last={idx === MORE_ROWS.length - 1}
              />
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  sheet: {
    maxHeight: '78%',
    borderTopLeftRadius: RADIUS.sheet,
    borderTopRightRadius: RADIUS.sheet,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 9999,
    backgroundColor: '#696e74',
    alignSelf: 'center',
    marginTop: 10,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.gutter,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  title: {
    ...TYPE_SCALE.title,
  },
  list: {
    paddingBottom: 28,
  },
})
