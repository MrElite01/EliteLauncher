/**
 * Image processing and clipboard helpers that delegate to the Rust host
 * (image crate / arboard) instead of Electron's nativeImage / clipboard.
 */
import { hostCall } from './host'

export interface ThumbnailOptions {
  maxSide?: number
  width?: number
  height?: number
}

export interface ThumbnailResult {
  ok: boolean
  pngBase64?: string
  width?: number
  height?: number
  outWidth?: number
  outHeight?: number
}

export async function thumbnailFromPath(
  filePath: string,
  options: ThumbnailOptions = {},
): Promise<ThumbnailResult> {
  return hostCall<ThumbnailResult>('image.thumbnail', { path: filePath, ...options })
}

export async function thumbnailFromBase64(
  dataBase64: string,
  options: ThumbnailOptions = {},
): Promise<ThumbnailResult> {
  return hostCall<ThumbnailResult>('image.thumbnail', { dataBase64, ...options })
}

export async function copyImageToClipboard(filePath: string): Promise<void> {
  await hostCall('image.copyToClipboard', { path: filePath })
}
