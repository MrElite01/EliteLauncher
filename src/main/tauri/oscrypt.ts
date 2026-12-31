/**
 * Chromium OSCrypt-compatible string encryption ("v10" prefix, AES-256-GCM).
 *
 * The key is extracted from the same DPAPI-protected `os_crypt.encrypted_key`
 * that Electron used (%APPDATA%/EliteLauncher/Local State), so accounts saved
 * by the previous builds keep decrypting after the move to Tauri.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { hostInfo } from './host'

const PREFIX = 'v10'
const NONCE_LENGTH = 12
const TAG_LENGTH = 16
const MIN_LENGTH = PREFIX.length + NONCE_LENGTH + TAG_LENGTH

function getKey(): Buffer | null {
  if (!hostInfo.oscryptKey) return null
  const key = Buffer.from(hostInfo.oscryptKey, 'base64')
  return key.length === 32 ? key : null
}

export const safeStorage = {
  isEncryptionAvailable(): boolean {
    return getKey() !== null
  },

  encryptString(plainText: string): Buffer {
    const key = getKey()
    if (!key) throw new Error('Шифрованное хранилище недоступно')
    const nonce = randomBytes(NONCE_LENGTH)
    const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_LENGTH })
    const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()])
    return Buffer.concat([Buffer.from(PREFIX, 'ascii'), nonce, encrypted, cipher.getAuthTag()])
  },

  decryptString(encrypted: Buffer): string {
    const key = getKey()
    if (!key) throw new Error('Шифрованное хранилище недоступно')
    if (encrypted.length < MIN_LENGTH) throw new Error('Повреждённые зашифрованные данные')
    const prefix = encrypted.subarray(0, PREFIX.length).toString('ascii')
    if (prefix !== 'v10' && prefix !== 'v11') {
      throw new Error(`Неподдерживаемый формат шифрования: ${prefix}`)
    }
    const nonce = encrypted.subarray(PREFIX.length, PREFIX.length + NONCE_LENGTH)
    const tag = encrypted.subarray(encrypted.length - TAG_LENGTH)
    const data = encrypted.subarray(PREFIX.length + NONCE_LENGTH, encrypted.length - TAG_LENGTH)
    const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_LENGTH })
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  },
}
