import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ZipEntryInfo } from '../instances/modMetadata'
import { getResourcesPath } from '../paths'

const MAX_LIST_OUTPUT = 32 * 1024 * 1024
const MAX_TEXT_OUTPUT = 8 * 1024 * 1024
const MAX_ERROR_OUTPUT = 32 * 1024

let resolvedUnrar: string | null = null

/** Является ли файл RAR-архивом (по расширению). */
export function isRarArchive(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === '.rar'
}

/**
 * Ищет UnRAR: сначала встроенный в ресурсы лаунчера, затем установленный
 * WinRAR, затем команду из PATH. Встроенный бинарник делает поддержку RAR
 * независимой от того, установлен ли WinRAR у пользователя.
 */
function resolveUnrar(): string {
  if (resolvedUnrar) return resolvedUnrar

  const candidates = [
    path.join(getResourcesPath(), 'rar', 'unrar.exe'),
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'WinRAR', 'UnRAR.exe') : '',
    process.env['ProgramFiles(x86)']
      ? path.join(process.env['ProgramFiles(x86)'] as string, 'WinRAR', 'UnRAR.exe')
      : '',
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      resolvedUnrar = candidate
      return candidate
    }
  }
  resolvedUnrar = 'unrar'
  return resolvedUnrar
}

function decodeConsole(buffer: Buffer): string {
  try {
    return new TextDecoder('ibm866').decode(buffer)
  } catch {
    return buffer.toString('utf8')
  }
}

interface UnrarResult {
  code: number | null
  stdout: Buffer
  stderr: Buffer
}

function runUnrar(args: string[], maxStdout: number): Promise<UnrarResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(resolveUnrar(), args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutSize = 0
    let stderrSize = 0
    let settled = false

    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      reject(error)
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutSize >= maxStdout) return
      const part = chunk.subarray(0, Math.max(0, maxStdout - stdoutSize))
      stdoutSize += part.length
      stdoutChunks.push(part)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrSize >= MAX_ERROR_OUTPUT) return
      const part = chunk.subarray(0, Math.max(0, MAX_ERROR_OUTPUT - stderrSize))
      stderrSize += part.length
      stderrChunks.push(part)
    })
    child.once('error', fail)
    child.once('close', (code) => {
      if (settled) return
      settled = true
      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks),
      })
    })
  })
}

/** Список файлов и папок RAR-архива. */
export async function readRarEntries(archivePath: string): Promise<ZipEntryInfo[]> {
  const result = await runUnrar(['lb', '-p-', '-c-', archivePath], MAX_LIST_OUTPUT)
  if (result.code !== 0) {
    throw new Error(`UnRAR не смог прочитать архив (код ${result.code ?? '—'})`)
  }
  return decodeConsole(result.stdout)
    .split(/\r?\n/)
    .map((line) => line.replace(/\r/g, '').trim())
    .filter(Boolean)
    .map((name) => ({
      name,
      compressionMethod: 0,
      compressedSize: 0,
      uncompressedSize: 0,
      localHeaderOffset: 0,
    }))
}

/** Читает текстовый файл из RAR-архива (например, манифест сборки). */
export async function readRarEntryText(
  archivePath: string,
  targetName: string,
): Promise<string | null> {
  const name = targetName.replaceAll('/', '\\')
  const result = await runUnrar(['p', '-inul', '-p-', archivePath, name], MAX_TEXT_OUTPUT).catch(
    () => null,
  )
  if (!result || result.code !== 0) return null
  return result.stdout.toString('utf8')
}

/**
 * Распаковывает RAR-архив во временную папку. Прогресс берём из вывода
 * UnRAR (он печатает общий процент извлечения), чтобы окно установки
 * показывало реальный ход распаковки больших сборок.
 */
export async function extractRar(
  archivePath: string,
  destination: string,
  options: {
    onProgress?: (fraction: number, detail?: string) => void
    signal?: AbortSignal
  } = {},
): Promise<void> {
  if (options.signal?.aborted) throw new Error('Распаковка отменена.')
  await fs.mkdir(destination, { recursive: true })
  const destinationArg = destination.endsWith(path.sep) ? destination : `${destination}${path.sep}`
  const args = ['x', '-o+', '-y', '-p-', archivePath, destinationArg]

  await new Promise<void>((resolve, reject) => {
    const child = spawn(resolveUnrar(), args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const errorChunks: Buffer[] = []
    let errorSize = 0
    let percent = 0
    let settled = false

    const cleanup = (): void => {
      options.signal?.removeEventListener('abort', onAbort)
    }
    const finish = (action: () => void): void => {
      if (settled) return
      settled = true
      cleanup()
      action()
    }
    const onAbort = (): void => {
      if (!settled) child.kill()
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    if (options.signal?.aborted) child.kill()

    const handleOutput = (chunk: Buffer): void => {
      const text = chunk.toString('latin1')
      const matches = text.matchAll(/(\d{1,3})%/g)
      for (const match of matches) {
        const value = Number(match[1])
        if (!Number.isFinite(value)) continue
        const clamped = Math.min(1, Math.max(0, value / 100))
        if (clamped > percent) {
          percent = clamped
          options.onProgress?.(percent, path.basename(archivePath))
        }
      }
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      handleOutput(chunk)
      if (errorSize < MAX_ERROR_OUTPUT) {
        const part = chunk.subarray(0, Math.max(0, MAX_ERROR_OUTPUT - errorSize))
        errorSize += part.length
        errorChunks.push(part)
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      handleOutput(chunk)
      if (errorSize < MAX_ERROR_OUTPUT) {
        const part = chunk.subarray(0, Math.max(0, MAX_ERROR_OUTPUT - errorSize))
        errorSize += part.length
        errorChunks.push(part)
      }
    })
    child.once('error', (error) => {
      finish(() => reject(error))
    })
    child.once('close', (code) => {
      finish(() => {
        if (options.signal?.aborted) {
          reject(new Error('Распаковка отменена.'))
          return
        }
        if (code === 0) {
          options.onProgress?.(1, path.basename(archivePath))
          resolve()
          return
        }
        const details = decodeConsole(Buffer.concat(errorChunks)).trim().slice(-1000)
        reject(
          new Error(
            `UnRAR не смог распаковать архив (код ${code ?? '—'})${details ? `: ${details}` : ''}`,
          ),
        )
      })
    })
  })
}
