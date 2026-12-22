import fs from 'node:fs/promises'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { getResourcesPath } from '../paths'
import { logger } from '../utils/logger'

const CORE_MOD_MANAGER = 'cpw/mods/fml/relauncher/CoreModManager.class'
const SIGNATURE_FILE = /^META-INF\/.*\.(?:SF|RSA|DSA)$/i

/**
 * Forge 1.7.2 падает на Java 8 с ConcurrentModificationException:
 * CoreModManager.sortTweakList() сортирует список Tweaks прямо во время
 * обхода в LaunchWrapper 1.9. Заменяем CoreModManager на версию, которая
 * сортирует копию и записывает её через List.set (без изменения modCount).
 */
export async function ensureForge172Java8Patch(jarPath: string): Promise<void> {
  const patchPath = path.join(getResourcesPath(), 'forge', 'CoreModManager-1.7.2.class')
  const patch = await fs.readFile(patchPath).catch(() => null)
  if (!patch) {
    logger.warn('Не найден патч CoreModManager для Forge 1.7.2')
    return
  }

  try {
    const stat = await fs.stat(jarPath).catch(() => null)
    if (!stat?.isFile()) return

    const zip = new AdmZip(jarPath)
    const entry = zip.getEntry(CORE_MOD_MANAGER)
    if (!entry) return

    const signatures = zip.getEntries().filter((item) => SIGNATURE_FILE.test(item.entryName))
    if (entry.getData().equals(patch) && signatures.length === 0) return

    zip.updateFile(CORE_MOD_MANAGER, patch)
    for (const signature of signatures) zip.deleteFile(signature.entryName)
    zip.writeZip(jarPath)
    logger.info('Применён патч CoreModManager для Forge 1.7.2 (Java 8)')
  } catch (error) {
    logger.warn('Не удалось применить патч CoreModManager для Forge 1.7.2', error)
  }
}
