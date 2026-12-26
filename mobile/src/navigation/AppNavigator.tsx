import React, { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { NavigationContainer } from '@react-navigation/native'
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { Ionicons } from '@expo/vector-icons'
import { useApp } from '../context/AppContext'
import { useTheme } from '../theme/ThemeContext'
import { haptics } from '../lib/haptics'
import { RADIUS, TYPE_SCALE } from '../theme/tokens'
import { LoginScreen } from '../screens/LoginScreen'
import { DailyHQScreen } from '../screens/DailyHQScreen'
import { BudgetScreen } from '../screens/BudgetScreen'
import { LedgerScreen } from '../screens/LedgerScreen'
import { GoalsScreen } from '../screens/GoalsScreen'
import { DietScreen } from '../screens/DietScreen'
import { DebtsScreen } from '../screens/DebtsScreen'
import { ProjectsScreen } from '../screens/ProjectsScreen'
import { RepairsScreen } from '../screens/RepairsScreen'
import { LearnScreen } from '../screens/LearnScreen'
import { AskScreen } from '../screens/AskScreen'
import { SettingsScreen } from '../screens/SettingsScreen'
import { MoreSheet, type MoreRoute } from '../components/ui/MoreSheet'
import { QuickLogSheet } from '../components/ui/QuickLogSheet'
import { StatusDot } from '../components/ui/StatusDot'

const Tab = createBottomTabNavigator()
const Stack = createNativeStackNavigator()

function HeaderRight({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { palette, zenMode, toggleZenMode } = useTheme()
  const { offline, pendingCount, previewMode } = useApp()

  return (
    <View style={styles.headerRight}>
      <StatusDot
        status={offline ? 'offline' : pendingCount > 0 ? 'attention' : 'ok'}
        label={previewMode ? 'Demo' : offline ? 'Offline' : pendingCount > 0 ? `${pendingCount}` : 'Live'}
      />
      <Pressable
        onPress={() => {
          haptics.tick()
          toggleZenMode()
        }}
        style={({ pressed }) => [styles.headerBtn, pressed && { transform: [{ scale: 0.94 }] }]}
        accessibilityRole="button"
        accessibilityLabel="Toggle Privacy Mask"
      >
        <Ionicons name={zenMode ? 'eye-off-outline' : 'eye-outline'} size={20} color={palette.foreground} />
      </Pressable>
      <Pressable
        onPress={() => {
          haptics.tick()
          onOpenSettings()
        }}
        style={({ pressed }) => [styles.headerBtn, pressed && { transform: [{ scale: 0.94 }] }]}
        accessibilityRole="button"
        accessibilityLabel="Open Settings"
      >
        <Ionicons name="settings-outline" size={20} color={palette.foreground} />
      </Pressable>
    </View>
  )
}

function MainTabs({ navigation }: { navigation: any }) {
  const { palette } = useTheme()
  const { openQuickLog } = useApp()
  const insets = useSafeAreaInsets()
  const [moreVisible, setMoreVisible] = useState(false)

  const navigateRoute = (route: MoreRoute | string) => {
    navigation.navigate(route)
  }

  return (
    <View style={{ flex: 1, backgroundColor: palette.background }}>
      <Tab.Navigator
        screenOptions={{
          animation: 'none',
          headerStyle: { backgroundColor: palette.card },
          headerTintColor: palette.foreground,
          headerShadowVisible: false,
          headerRight: () => <HeaderRight onOpenSettings={() => navigation.navigate('Settings')} />,
          tabBarStyle: {
            backgroundColor: palette.card,
            borderTopColor: palette.border,
            height: 60 + insets.bottom,
            paddingBottom: Math.max(8, insets.bottom),
          },
          tabBarActiveTintColor: palette.accent,
          tabBarInactiveTintColor: palette.muted,
          tabBarLabelStyle: { fontSize: 12, fontWeight: '500' },
        }}
      >
        <Tab.Screen
          name="DailyHQ"
          options={{
            title: 'Daily HQ',
            tabBarIcon: ({ color, size }) => <Ionicons name="home-outline" size={size} color={color} />,
          }}
        >
          {() => <DailyHQScreen onNavigateMore={navigateRoute} />}
        </Tab.Screen>
        <Tab.Screen
          name="Budget"
          component={BudgetScreen}
          options={{
            title: 'Budget',
            tabBarIcon: ({ color, size }) => <Ionicons name="pie-chart-outline" size={size} color={color} />,
          }}
        />
        <Tab.Screen
          name="Ledger"
          component={LedgerScreen}
          options={{
            title: 'Ledger',
            tabBarIcon: ({ color, size }) => <Ionicons name="list-outline" size={size} color={color} />,
          }}
        />
        <Tab.Screen
          name="Ask"
          component={AskScreen}
          options={{
            title: 'Assistant',
            tabBarLabel: 'Assistant',
            tabBarIcon: ({ color, size }) => <Ionicons name="mic-outline" size={size} color={color} />,
          }}
        />
        <Tab.Screen
          name="MoreTrigger"
          options={{
            title: 'More',
            tabBarIcon: ({ color, size }) => <Ionicons name="grid-outline" size={size} color={color} />,
          }}
          listeners={{
            tabPress: (e) => {
              e.preventDefault()
              setMoreVisible(true)
            },
          }}
        >
          {() => <View />}
        </Tab.Screen>
      </Tab.Navigator>

      <Pressable
        onPress={() => openQuickLog()}
        accessibilityRole="button"
        accessibilityLabel="Quick Log Transaction"
        style={({ pressed }) => [
          styles.fab,
          {
            bottom: 76 + insets.bottom,
            backgroundColor: palette.accent,
            transform: [{ scale: pressed ? 0.96 : 1 }],
          },
        ]}
      >
        <Ionicons name="add" size={26} color={palette.onAccent} />
      </Pressable>

      <MoreSheet visible={moreVisible} onClose={() => setMoreVisible(false)} onSelect={navigateRoute} />
      <QuickLogSheet />
    </View>
  )
}

export function AppNavigator() {
  const { palette } = useTheme()
  const { session, previewMode, authReady, biometricLocked } = useApp()

  if (!authReady) {
    return (
      <View style={[styles.loading, { backgroundColor: palette.background }]}>
        <Text style={[TYPE_SCALE.label, { color: palette.accent }]}>JARE MAINFRAME</Text>
      </View>
    )
  }

  const canEnter = Boolean((session || previewMode) && !biometricLocked)

  return (
    <NavigationContainer>
      {canEnter ? (
        <Stack.Navigator
          screenOptions={{
            headerStyle: { backgroundColor: palette.card },
            headerTintColor: palette.foreground,
            headerShadowVisible: false,
            contentStyle: { backgroundColor: palette.background },
          }}
        >
          <Stack.Screen name="HomeTabs" component={MainTabs} options={{ headerShown: false }} />
          <Stack.Screen name="Diet" component={DietScreen} options={{ title: 'Diet' }} />
          <Stack.Screen name="Goals" component={GoalsScreen} options={{ title: 'Goals' }} />
          <Stack.Screen name="Learn" component={LearnScreen} options={{ title: 'Learn' }} />
          <Stack.Screen name="Debts" component={DebtsScreen} options={{ title: 'Debts' }} />
          <Stack.Screen name="Projects" component={ProjectsScreen} options={{ title: 'Projects' }} />
          <Stack.Screen name="Repairs" component={RepairsScreen} options={{ title: 'Repairs' }} />
          <Stack.Screen name="Settings" component={SettingsScreen} options={{ title: 'Settings' }} />
        </Stack.Navigator>
      ) : (
        <LoginScreen />
      )}
    </NavigationContainer>
  )
}

const styles = StyleSheet.create({
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 8 },
  headerBtn: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  fab: {
    position: 'absolute',
    right: 16,
    width: 56,
    height: 56,
    borderRadius: RADIUS.full,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
  },
})
