/**
 * Auto-updater for the Tauri build.
 *
 * Keeps the subset of the electron-updater API used by `src/main/updater.ts`:
 * GitHub releases -> `<channel>.yml` manifest -> NSIS installer download with
 * sha512 verification -> launch installer after the launcher exits.
 *
 * The old Electron builds keep updating from the same `beta.yml` manifest, so
 * both generations of the launcher share one release feed.
 */
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { hostInfo } from './host'
import { app } from './runtime'

const REPO = 'MrElite01/EliteLauncher'
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=30`
const CHANNEL_FILE = 'beta.yml'
const UPDATE_DIR_NAME = 'EliteLauncher-updater'

export interface UpdateFileInfo {
  url: string
  sha512: string
  size?: number
}

export interface UpdateInfo {
  version: string
  releaseName?: string | null
  releaseNotes?: string | Array<{ version: string | null; note: string | null }> | null
  releaseDate?: string
  files?: UpdateFileInfo[]
  path?: string
  sha512?: string
  stagingPercentage?: number
}

export interface UpdateCheckResult {
  isUpdateAvailable: boolean
  updateInfo: UpdateInfo
}

export interface DownloadProgress {
  total: number
  delta: number
  transferred: number
  percent: number
  bytesPerSecond: number
}

interface UpdaterLogger {
  info?: (message?: unknown) => void
  warn?: (message?: unknown) => void
  error?: (message?: unknown) => void
  debug?: (message?: unknown) => void
}

interface GitHubAsset {
  name?: unknown
  browser_download_url?: unknown
  size?: unknown
}

interface GitHubRelease {
  tag_name?: unknown
  name?: unknown
  body?: unknown
  draft?: unknown
  prerelease?: unknown
  published_at?: unknown
  assets?: unknown
}

interface ParsedRelease {
  tag: string
  name: string | null
  body: string | null
  prerelease: boolean
  publishedAt: string
  assets: Array<{ name: string; url: string; size: number }>
}

// ---------------------------------------------------------------------------
// semver (enough for CalVer-style "0.4.0-beta" version strings)
// ---------------------------------------------------------------------------

interface SemVer {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

function parseSemver(raw: string): SemVer | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    raw.trim(),
  )
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  }
}

function compareIdentifiers(a: string, b: string): number {
  const aNumeric = /^\d+$/.test(a)
  const bNumeric = /^\d+$/.test(b)
  if (aNumeric && bNumeric) return Math.sign(Number(a) - Number(b))
  if (aNumeric) return -1
  if (bNumeric) return 1
  if (a === b) return 0
  return a < b ? -1 : 1
}

function compareSemver(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return Math.sign(a.major - b.major)
  if (a.minor !== b.minor) return Math.sign(a.minor - b.minor)
  if (a.patch !== b.patch) return Math.sign(a.patch - b.patch)
  const aPre = a.prerelease
  const bPre = b.prerelease
  if (aPre.length === 0 && bPre.length === 0) return 0
  if (aPre.length === 0) return 1
  if (bPre.length === 0) return -1
  const length = Math.max(aPre.length, bPre.length)
  for (let index = 0; index < length; index += 1) {
    const aId = aPre[index]
    const bId = bPre[index]
    if (aId === undefined) return -1
    if (bId === undefined) return 1
    const diff = compareIdentifiers(aId, bId)
    if (diff !== 0) return diff
  }
  return 0
}

// ---------------------------------------------------------------------------
// beta.yml parser (subset of YAML emitted by electron-builder's publisher)
// ---------------------------------------------------------------------------

function unquoteScalar(raw: string): string {
  const value = raw.trim()
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'")
  }
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      const parsed: unknown = JSON.parse(value)
      if (typeof parsed === 'string') return parsed
    } catch {
      // fall through: keep raw contents
    }
    return value.slice(1, -1)
  }
  return value
}

export function parseChannelYaml(text: string): UpdateInfo {
  const lines = text.split(/\r?\n/)
  const top: Record<string, string> = {}
  const files: Array<Record<string, string>> = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index] ?? ''
    const trimmed = line.trim()
    index += 1
    if (!trimmed || trimmed.startsWith('#')) continue

    if (trimmed === 'files:') {
      let current: Record<string, string> | null = null
      while (index < lines.length) {
        const entry = lines[index] ?? ''
        const entryTrimmed = entry.trim()
        if (!entryTrimmed || entryTrimmed.startsWith('#')) {
          index += 1
          continue
        }
        const indent = entry.length - entry.trimStart().length
        if (indent === 0) break
        const listMatch = /^\s*-\s*([A-Za-z0-9_]+):\s*(.*)$/.exec(entry)
        const listKey = listMatch?.[1]
        if (listMatch && listKey) {
          current = { [listKey]: unquoteScalar(listMatch[2] ?? '') }
          files.push(current)
        } else {
          const propMatch = /^\s+([A-Za-z0-9_]+):\s*(.*)$/.exec(entry)
          const propKey = propMatch?.[1]
          if (propMatch && current && propKey) {
            current[propKey] = unquoteScalar(propMatch[2] ?? '')
          }
        }
        index += 1
      }
      continue
    }

    const match = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line)
    if (!match) continue
    const key = match[1] ?? ''
    const rawValue = match[2] ?? ''
    if (/^[|>][+-]?$/.test(rawValue.trim())) {
      const folded = rawValue.trim().startsWith('>')
      const chomp = rawValue.trim().endsWith('-')
      const block: string[] = []
      while (index < lines.length) {
        const next = lines[index] ?? ''
        if (!(next.trim() === '' || /^\s/.test(next))) break
        block.push(next.trim())
        index += 1
      }
      while (block.length > 0 && block[block.length - 1] === '') block.pop()
      let joined = folded ? block.join(' ') : block.join('\n')
      if (!chomp) joined += '\n'
      top[key] = joined
    } else {
      top[key] = unquoteScalar(rawValue)
    }
  }

  const parsedFiles: UpdateFileInfo[] = []
  for (const file of files) {
    const url = file.url
    if (!url) continue
    const rawSize = file.size
    const size = rawSize !== undefined && rawSize !== '' ? Number(rawSize) : undefined
    parsedFiles.push({
      url,
      sha512: file.sha512 ?? '',
      size: size !== undefined && Number.isFinite(size) ? size : undefined,
    })
  }

  return {
    version: top.version ?? '',
    path: top.path || parsedFiles[0]?.url,
    sha512: top.sha512 || parsedFiles[0]?.sha512,
    releaseName: top.releaseName || undefined,
    releaseNotes: top.releaseNotes || undefined,
    releaseDate: top.releaseDate || undefined,
    files: parsedFiles,
  }
}

// ---------------------------------------------------------------------------
// The updater itself
// ---------------------------------------------------------------------------

function pickString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function toRelease(payload: unknown): ParsedRelease | null {
  if (!payload || typeof payload !== 'object') return null
  const raw = payload as GitHubRelease
  if (raw.draft === true) return null
  const tag = pickString(raw.tag_name)
  if (!tag) return null
  const assets: ParsedRelease['assets'] = []
  if (Array.isArray(raw.assets)) {
    for (const entry of raw.assets as GitHubAsset[]) {
      if (!entry || typeof entry !== 'object') continue
      const name = pickString(entry.name)
      const url = pickString(entry.browser_download_url)
      const size = typeof entry.size === 'number' ? entry.size : 0
      if (name && url) assets.push({ name, url, size })
    }
  }
  return {
    tag,
    name: pickString(raw.name) || null,
    body: pickString(raw.body) || null,
    prerelease: raw.prerelease === true,
    publishedAt: pickString(raw.published_at),
    assets,
  }
}

function spawnInstaller(
  log: UpdaterLogger,
  installerPath: string,
  silent: boolean,
  forceRunAfter: boolean,
): void {
  const installDir = path.dirname(hostInfo.exePath)
  const args = silent ? `/S /D=${installDir}` : ''
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    'try {',
    '  $p = Get-Process -Id ([int]$env:ELITE_UPDATE_WAIT_PID) -ErrorAction Stop',
    '  $null = $p.WaitForExit(60000)',
    '} catch {}',
    'Start-Sleep -Milliseconds 400',
    '$installer = $env:ELITE_UPDATE_INSTALLER',
    '$installerArgs = $env:ELITE_UPDATE_ARGS',
    'if ($installerArgs) {',
    '  Start-Process -FilePath $installer -ArgumentList $installerArgs -Wait',
    '} else {',
    '  Start-Process -FilePath $installer -Wait',
    '}',
    'if ($env:ELITE_UPDATE_FORCE_RUN) {',
    '  Start-Process -FilePath $env:ELITE_UPDATE_FORCE_RUN',
    '}',
  ].join('\r\n')
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ELITE_UPDATE_WAIT_PID: String(process.pid),
    ELITE_UPDATE_INSTALLER: installerPath,
    ELITE_UPDATE_ARGS: args,
    ELITE_UPDATE_FORCE_RUN: forceRunAfter ? hostInfo.exePath : '',
  }
  try {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env,
      },
    )
    child.on('error', (error) =>
      log.error?.(`Не удалось запустить установщик обновления: ${error.message}`),
    )
    child.unref()
  } catch (error) {
    log.error?.(
      `Не удалось запустить установщик обновления: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

class TauriUpdater extends EventEmitter {
  autoDownload = false
  autoInstallOnAppQuit = true
  allowPrerelease = false
  logger: UpdaterLogger | null = null
  private downloadedInstaller: string | null = null
  private downloadedInfo: UpdateInfo | null = null
  private latest: { release: ParsedRelease; info: UpdateInfo; version: SemVer } | null = null
  private downloading: Promise<string[]> | null = null
  private quitAndInstallCalled = false

  constructor() {
    super()
    app.on('quit', () => {
      if (this.quitAndInstallCalled) return
      if (!this.autoInstallOnAppQuit) return
      if (!this.downloadedInstaller) return
      spawnInstaller(this.logger ?? {}, this.downloadedInstaller, true, false)
    })
  }

  private log(level: keyof UpdaterLogger, message: string): void {
    const fn = this.logger?.[level]
    if (typeof fn === 'function') fn(message)
  }

  private async fetchReleases(): Promise<ParsedRelease[]> {
    const response = await fetch(RELEASES_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `${hostInfo.appName}/${hostInfo.appVersion}`,
      },
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) {
      throw new Error(`GitHub вернул ошибку ${response.status} при проверке обновлений.`)
    }
    const payload: unknown = await response.json()
    if (!Array.isArray(payload)) {
      throw new Error('Некорректный ответ GitHub при проверке обновлений.')
    }
    const releases: ParsedRelease[] = []
    for (const entry of payload) {
      const release = toRelease(entry)
      if (release) releases.push(release)
    }
    return releases
  }

  async checkForUpdates(): Promise<UpdateCheckResult | null> {
    this.emit('checking-for-update')
    try {
      const currentRaw = hostInfo.appVersion
      const current = parseSemver(currentRaw)
      if (!current) throw new Error(`Некорректная версия приложения: ${currentRaw}`)

      const releases = await this.fetchReleases()
      const candidates: Array<{ release: ParsedRelease; info: UpdateInfo }> = []
      for (const release of releases) {
        if (release.prerelease && !this.allowPrerelease) continue
        const manifestAsset = release.assets.find((asset) => asset.name === CHANNEL_FILE)
        if (!manifestAsset) continue
        const manifestResponse = await fetch(manifestAsset.url, {
          headers: { 'User-Agent': `${hostInfo.appName}/${hostInfo.appVersion}` },
          signal: AbortSignal.timeout(30_000),
        })
        if (!manifestResponse.ok) {
          this.log(
            'warn',
            `Не удалось загрузить ${CHANNEL_FILE} из ${release.tag}: HTTP ${manifestResponse.status}`,
          )
          continue
        }
        const info = parseChannelYaml(await manifestResponse.text())
        const version = parseSemver(info.version)
        if (!version) continue
        if (release.prerelease && version.prerelease.length === 0) {
          // The manifest of a prerelease tag may still carry a stable version; trust only semver data.
          this.log(
            'debug',
            `Пропуск ${release.tag}: версия ${info.version} без prerelease-суффикса`,
          )
        }
        if (!info.releaseName) info.releaseName = release.name ?? release.tag
        if (!info.releaseNotes) info.releaseNotes = release.body ?? undefined
        if (!info.releaseDate) info.releaseDate = release.publishedAt || undefined
        candidates.push({ release, info })
      }

      let best: { release: ParsedRelease; info: UpdateInfo; version: SemVer } | null = null
      for (const candidate of candidates) {
        const version = parseSemver(candidate.info.version)
        if (!version) continue
        if (!best || compareSemver(version, best.version) > 0) {
          best = { ...candidate, version }
        }
      }

      if (!best) {
        this.latest = null
        const info: UpdateInfo = { version: currentRaw }
        this.emit('update-not-available', info)
        return { isUpdateAvailable: false, updateInfo: info }
      }

      this.latest = best
      const result: UpdateCheckResult = {
        isUpdateAvailable: compareSemver(best.version, current) > 0,
        updateInfo: best.info,
      }
      if (result.isUpdateAvailable) {
        this.emit('update-available', best.info)
      } else {
        this.emit('update-not-available', best.info)
      }
      return result
    } catch (error) {
      this.emit('error', error)
      throw error
    }
  }

  async downloadUpdate(): Promise<string[]> {
    if (this.downloading) return this.downloading
    const task = this.performDownload()
    this.downloading = task
    try {
      return await task
    } finally {
      this.downloading = null
    }
  }

  private async performDownload(): Promise<string[]> {
    try {
      const current = parseSemver(hostInfo.appVersion)
      const latest = this.latest
      if (!latest || !current || compareSemver(latest.version, current) <= 0) {
        throw new Error('Обновление не найдено. Сначала проверьте наличие обновлений.')
      }
      const { info, release } = latest
      const file = info.files?.[0]
      const url = file?.url ?? info.path
      const expectedSha512 = file?.sha512 ?? info.sha512 ?? ''
      if (!url) throw new Error('В манифесте обновления не указан установщик.')

      const asset = release.assets.find((item) => item.name === url)
      const downloadUrl =
        asset?.url ??
        `https://github.com/${REPO}/releases/download/${encodeURIComponent(release?.tag ?? info.version)}/${encodeURIComponent(url)}`

      this.log('info', `Скачивание обновления ${info.version}: ${downloadUrl}`)
      const response = await fetch(downloadUrl, {
        headers: { 'User-Agent': `${hostInfo.appName}/${hostInfo.appVersion}` },
        redirect: 'follow',
        signal: AbortSignal.timeout(30 * 60 * 1000),
      })
      if (!response.ok || !response.body) {
        throw new Error(`Не удалось скачать обновление: HTTP ${response.status}.`)
      }
      const total = Number(response.headers.get('content-length')) || file?.size || asset?.size || 0
      const directory = path.join(os.tmpdir(), UPDATE_DIR_NAME)
      await fs.mkdir(directory, { recursive: true })
      const fileName = path.basename(url)
      const target = path.join(directory, fileName)
      const partial = `${target}.download`
      const handle = await fs.open(partial, 'w')
      const hash = createHash('sha512')
      const reader = response.body.getReader()
      let transferred = 0
      let lastEmit = Date.now()
      let lastTransferred = 0
      let lastTime = lastEmit
      const emitProgress = (force: boolean): void => {
        const now = Date.now()
        if (!force && now - lastEmit < 200) return
        const elapsed = Math.max(1, now - lastTime) / 1000
        const percent = total > 0 ? Math.min(100, (transferred / total) * 100) : 0
        this.emit('download-progress', {
          total,
          delta: Math.max(0, transferred - lastTransferred),
          transferred,
          percent,
          bytesPerSecond: Math.round((transferred - lastTransferred) / elapsed),
        } satisfies DownloadProgress)
        lastEmit = now
        lastTransferred = transferred
        lastTime = now
      }
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value || value.byteLength === 0) continue
          transferred += value.byteLength
          hash.update(value)
          await handle.write(value)
          emitProgress(false)
        }
        await handle.close()
      } catch (error) {
        await handle.close().catch(() => undefined)
        await fs.rm(partial, { force: true }).catch(() => undefined)
        throw error
      }
      emitProgress(true)

      const digest = hash.digest('base64')
      if (expectedSha512 && digest !== expectedSha512) {
        await fs.rm(partial, { force: true }).catch(() => undefined)
        throw new Error('Контрольная сумма скачанного обновления не совпадает.')
      }
      await fs.rm(target, { force: true }).catch(() => undefined)
      await fs.rename(partial, target)

      this.downloadedInstaller = target
      this.downloadedInfo = info
      this.emit('update-downloaded', info)
      return [target]
    } catch (error) {
      this.emit('error', error)
      throw error
    }
  }

  /**
   * Закрывает лаунчер и запускает установщик скачанного обновления.
   * Скрипт-помощник дожидается выхода текущего процесса, чтобы установщик
   * мог заменить файлы, а затем (при isForceRunAfter) открывает лаунчер.
   */
  quitAndInstall(isSilent = false, isForceRunAfter = false): void {
    if (!this.downloadedInstaller || !this.downloadedInfo) {
      this.log('warn', 'quitAndInstall вызван без скачанного обновления')
      return
    }
    this.quitAndInstallCalled = true
    spawnInstaller(this.logger ?? {}, this.downloadedInstaller, isSilent, isForceRunAfter)
    app.quit()
  }
}

export const autoUpdater = new TauriUpdater()
