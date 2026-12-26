import React from 'react'
import { Pressable, ScrollView, StyleSheet, Text } from 'react-native'
import { useTheme } from '../../theme/ThemeContext'
import { haptics } from '../../lib/haptics'
import { RADIUS, TYPE_SCALE } from '../../theme/tokens'

export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: Array<{ value: T; label: string }>
  value: T
  onChange: (next: T) => void
}) {
  const { palette } = useTheme()

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={[styles.bar, { backgroundColor: palette.surface2, borderColor: palette.border }]}
    >
      {options.map((opt) => {
        const active = opt.value === value
        return (
          <Pressable
            key={opt.value}
            onPress={() => {
              if (!active) haptics.tick()
              onChange(opt.value)
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            style={({ pressed }) => [
              styles.item,
              active && { backgroundColor: palette.card, borderColor: palette.border },
              pressed && { transform: [{ scale: 0.97 }] },
            ]}
          >
            <Text style={[styles.text, { color: active ? palette.foreground : palette.muted }]}>
              {opt.label}
            </Text>
          </Pressable>
        )
      })}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: RADIUS.control,
    borderWidth: 1,
    gap: 4,
  },
  item: {
    paddingHorizontal: 14,
    minHeight: 44,
    borderRadius: RADIUS.chip,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'transparent',
  },
  text: {
    ...TYPE_SCALE.bodySm,
    fontWeight: '600',
  },
})
