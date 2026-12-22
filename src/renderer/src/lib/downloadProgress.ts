import type { Language } from '@shared/constants'
import type { ModInstallProgress } from '@shared/types/modrinth'
import { formatBytes } from './format'

/** Готовые к показу байты загрузки: «12,4 МБ» и «из 130 МБ». */
export interface DownloadByteText {
  downloaded: string
  total?: string
}

export function downloadByteText(
  progress: Pick<ModInstallProgress, 'downloadedBytes' | 'totalBytes'>,
  language: Language,
): DownloadByteText | null {
  const downloaded = progress.downloadedBytes
  if (downloaded === undefined || !Number.isFinite(downloaded)) return null
  const total = progress.totalBytes
  return {
    downloaded: formatBytes(downloaded, language),
    ...(total !== undefined && total > 0 ? { total: formatBytes(total, language) } : {}),
  }
}
