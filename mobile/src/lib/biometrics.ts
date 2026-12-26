import * as LocalAuthentication from 'expo-local-authentication'

export async function isBiometricAvailable(): Promise<boolean> {
  try {
    const hasHardware = await LocalAuthentication.hasHardwareAsync()
    const isEnrolled = await LocalAuthentication.isEnrolledAsync()
    return hasHardware && isEnrolled
  } catch {
    return false
  }
}

export async function promptBiometricUnlock(reason = 'Unlock Jare Mainframe'): Promise<boolean> {
  try {
    const available = await isBiometricAvailable()
    if (!available) return false
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: reason,
      fallbackLabel: 'Use Passcode',
      cancelLabel: 'Cancel',
    })
    return result.success
  } catch {
    return false
  }
}
