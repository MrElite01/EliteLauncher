import fs from 'node:fs/promises'

function isRetryableRenameError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return (
    code === 'EEXIST' ||
    code === 'EPERM' ||
    code === 'EACCES' ||
    code === 'EBUSY' ||
    code === 'ENOTEMPTY'
  )
}

/**
 * Заменяет target заранее записанным temp-файлом. На POSIX это атомарный
 * rename. Если Windows не даёт переименовать поверх существующего файла,
 * оригинал сначала уводится в backup и возвращается на место при ошибке,
 * поэтому неудачная замена не уничтожает старый файл.
 */
export async function replaceFileAtomic(tempPath: string, targetPath: string): Promise<void> {
  try {
    await fs.rename(tempPath, targetPath)
    return
  } catch (error) {
    if (!isRetryableRenameError(error)) throw error
  }

  const backupPath = `${targetPath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2, 8)}.bak`
  let hadOriginal = false
  try {
    await fs.rename(targetPath, backupPath)
    hadOriginal = true
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error
  }

  try {
    await fs.rename(tempPath, targetPath)
  } catch (error) {
    if (hadOriginal) await fs.rename(backupPath, targetPath).catch(() => undefined)
    throw error
  }
  if (hadOriginal) await fs.rm(backupPath, { force: true }).catch(() => undefined)
}
