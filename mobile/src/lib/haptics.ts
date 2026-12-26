import * as Haptics from 'expo-haptics'

export const haptics = {
  tick() {
    Haptics.selectionAsync().catch(() => {})
  },
  confirm() {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
  },
  warn() {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {})
  },
}
