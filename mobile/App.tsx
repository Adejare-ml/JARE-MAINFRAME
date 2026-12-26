import React from 'react'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { ThemeProvider, useTheme } from './src/theme/ThemeContext'
import { AppProvider } from './src/context/AppContext'
import { AppNavigator } from './src/navigation/AppNavigator'

function RootShell() {
  const { mode } = useTheme()
  return (
    <>
      <StatusBar style={mode === 'light' ? 'dark' : 'light'} />
      <AppNavigator />
    </>
  )
}

export default function App() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <AppProvider>
          <RootShell />
        </AppProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  )
}
