/**
 * Pure chunked storage logic so >2048-byte Supabase JWT sessions never exceed
 * iOS Keychain / Android EncryptedSharedPreferences item size limits.
 * Tested standalone in Node without native runtime dependencies.
 */

export const CHUNK_SIZE = 1800
const META_SUFFIX = '__chunks'
const PART_PREFIX = '__chunk_'

export interface KeyValueDriver {
  getItem: (key: string) => Promise<string | null>
  setItem: (key: string, value: string) => Promise<void>
  deleteItem: (key: string) => Promise<void>
}

export function splitIntoChunks(value: string, chunkSize = CHUNK_SIZE): string[] {
  if (!value) return ['']
  const out: string[] = []
  for (let i = 0; i < value.length; i += chunkSize) {
    out.push(value.slice(i, i + chunkSize))
  }
  return out
}

export function createChunkedStorageAdapter(driver: KeyValueDriver, chunkSize = CHUNK_SIZE) {
  return {
    async getItem(key: string): Promise<string | null> {
      const metaRaw = await driver.getItem(`${key}${META_SUFFIX}`)
      if (!metaRaw) {
        return driver.getItem(key)
      }
      const count = Number.parseInt(metaRaw, 10)
      if (!Number.isFinite(count) || count <= 0) {
        return driver.getItem(key)
      }
      const parts: string[] = []
      for (let i = 0; i < count; i++) {
        const chunk = await driver.getItem(`${key}${PART_PREFIX}${i}`)
        if (chunk == null) return null
        parts.push(chunk)
      }
      return parts.join('')
    },

    async setItem(key: string, value: string): Promise<void> {
      const prevMeta = await driver.getItem(`${key}${META_SUFFIX}`)
      const prevCount = prevMeta ? Number.parseInt(prevMeta, 10) : 0

      if (value.length <= chunkSize) {
        await driver.setItem(key, value)
        if (prevCount > 0) {
          await driver.deleteItem(`${key}${META_SUFFIX}`)
          for (let i = 0; i < prevCount; i++) {
            await driver.deleteItem(`${key}${PART_PREFIX}${i}`)
          }
        }
        return
      }

      const chunks = splitIntoChunks(value, chunkSize)
      for (let i = 0; i < chunks.length; i++) {
        await driver.setItem(`${key}${PART_PREFIX}${i}`, chunks[i])
      }
      await driver.setItem(`${key}${META_SUFFIX}`, String(chunks.length))
      await driver.deleteItem(key)
      for (let i = chunks.length; i < prevCount; i++) {
        await driver.deleteItem(`${key}${PART_PREFIX}${i}`)
      }
    },

    async removeItem(key: string): Promise<void> {
      const prevMeta = await driver.getItem(`${key}${META_SUFFIX}`)
      const prevCount = prevMeta ? Number.parseInt(prevMeta, 10) : 0
      await driver.deleteItem(key)
      if (prevMeta) {
        await driver.deleteItem(`${key}${META_SUFFIX}`)
      }
      for (let i = 0; i < prevCount; i++) {
        await driver.deleteItem(`${key}${PART_PREFIX}${i}`)
      }
    },
  }
}

export function createSecureStoreAdapter() {
  // Lazy-import expo-secure-store only inside React Native runtime.
  const driver: KeyValueDriver = {
    async getItem(key: string) {
      const SecureStore = await import('expo-secure-store')
      return SecureStore.getItemAsync(key)
    },
    async setItem(key: string, value: string) {
      const SecureStore = await import('expo-secure-store')
      await SecureStore.setItemAsync(key, value, {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
      })
    },
    async deleteItem(key: string) {
      const SecureStore = await import('expo-secure-store')
      await SecureStore.deleteItemAsync(key)
    },
  }
  return createChunkedStorageAdapter(driver)
}
