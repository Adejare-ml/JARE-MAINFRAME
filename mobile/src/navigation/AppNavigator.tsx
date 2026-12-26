import React, { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { NavigationContainer } from '@react-navigation/native'
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { Ionicons } from '@expo/vector-icons'
import { useApp } from '../context/AppContext'
import { useTheme } from '../theme/ThemeContext'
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

function HeaderRight({ onOpenAsk, onOpenSettings }: { onOpenAsk: () => void; onOpenSettings: () => void }) {
  const { palette, zenMode, toggleZenMode } = useTheme()
  const { offline, pendingCount, previewMode } = useApp()

  return (
    <View style={styles.headerRight}>
      <StatusDot
        status={offline ? 'offline' : pendingCount > 0 ? 'attention' : 'ok'}
        label={previewMode ? 'Demo' : offline ? 'Offline' : pendingCount > 0 ? `${pendingCount}` : 'Live'}
      />
      <Pressable onPress={onOpenAsk} style={styles.headerBtn} accessibilityRole="button" accessibilityLabel="Open Voice and Meal Assistant">
        <Ionicons name="mic-outline" size={20} color={palette.accent} />
      </Pressable>
      <Pressable onPress={toggleZenMode} style={styles.headerBtn} accessibilityRole="button" accessibilityLabel="Toggle Zen Mode">
        <Ionicons name={zenMode ? 'eye-off-outline' : 'eye-outline'} size={20} color={palette.foreground} />
      </Pressable>
      <Pressable onPress={onOpenSettings} style={styles.headerBtn} accessibilityRole="button" accessibilityLabel="Open Settings">
        <Ionicons name="settings-outline" size={20} color={palette.foreground} />
      </Pressable>
    </View>
  )
}

function MainTabs({ navigation }: { navigation: any }) {
  const { palette } = useTheme()
  const { openQuickLog } = useApp()
  const [moreVisible, setMoreVisible] = useState(false)

  const navigateMore = (route: MoreRoute | string) => {
    navigation.navigate(route)
  }

  return (
    <View style={{ flex: 1, backgroundColor: palette.background }}>
      <Tab.Navigator
        screenOptions={{
          headerStyle: { backgroundColor: palette.card },
          headerTintColor: palette.foreground,
          headerShadowVisible: false,
          headerRight: () => (
            <HeaderRight
              onOpenAsk={() => navigation.navigate('Ask')}
              onOpenSettings={() => navigation.navigate('Settings')}
            />
          ),
          tabBarStyle: {
            backgroundColor: palette.card,
            borderTopColor: palette.border,
            height: 60,
            paddingBottom: 6,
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
          {() => <DailyHQScreen onNavigateMore={navigateMore} />}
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
          name="Goals"
          component={GoalsScreen}
          options={{
            title: 'Goals',
            tabBarIcon: ({ color, size }) => <Ionicons name="flag-outline" size={size} color={color} />,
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
            backgroundColor: palette.accent,
            transform: [{ scale: pressed ? 0.96 : 1 }],
          },
        ]}
      >
        <Ionicons name="add" size={26} color={palette.onAccent} />
      </Pressable>

      <MoreSheet visible={moreVisible} onClose={() => setMoreVisible(false)} onSelect={navigateMore} />
      <QuickLogSheet />
    </View>
  )
}

export function AppNavigator() {
  const { palette } = useTheme()
  const { session, previewMode, authReady, biometricLocked, data } = useApp()

  if (!authReady) {
    return (
      <View style={[styles.loading, { backgroundColor: palette.background }]}>
        <Text style={[TYPE_SCALE.label, { color: palette.accent }]}>JARE MAINFRAME</Text>
      </View>
    )
  }

  const canEnter = Boolean(session || previewMode || (!biometricLocked && data.wallets.length > 0)) && !biometricLocked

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
          <Stack.Screen name="Learn" component={LearnScreen} options={{ title: 'Learn' }} />
          <Stack.Screen name="Debts" component={DebtsScreen} options={{ title: 'Debts' }} />
          <Stack.Screen name="Projects" component={ProjectsScreen} options={{ title: 'Projects' }} />
          <Stack.Screen name="Repairs" component={RepairsScreen} options={{ title: 'Repairs' }} />
          <Stack.Screen name="Ask" component={AskScreen} options={{ title: 'Mainframe Assistant' }} />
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
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingRight: 8 },
  headerBtn: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  fab: {
    position: 'absolute',
    right: 16,
    bottom: 76,
    width: 54,
    height: 54,
    borderRadius: RADIUS.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
