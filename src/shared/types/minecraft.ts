/** Типы реального запуска Minecraft (этап 4). */

export const DOWNLOAD_MIRRORS = ['official', 'bmclapi'] as const
export type DownloadMirror = (typeof DOWNLOAD_MIRRORS)[number]

export interface JavaRuntimeInfo {
  /** Абсолютный путь к java.exe / java. */
  path: string
  /** Полная версия из `java -version`, например 21.0.5. */
  version: string
  /** Мажорная версия: 8, 17, 21... */
  major: number
  source: 'custom' | 'managed' | 'system'
}

export interface JavaDetectionResult {
  /** Лучший найденный кандидат или null. */
  found: JavaRuntimeInfo | null
  candidates: JavaRuntimeInfo[]
  /** Рекомендуемая мажорная версия для выбранной игры. */
  expectedMajor: number
  /** Каталог, куда лаунчер ставит собственные JDK. */
  managedDirectory: string
}

export type MinecraftStage =
  | 'checking-java'
  | 'downloading-java'
  | 'fetching-manifest'
  | 'downloading-version'
  | 'verifying-files'
  | 'downloading-client'
  | 'downloading-libraries'
  | 'downloading-assets'
  | 'extracting-natives'
  | 'launching'
  | 'starting-game'
  | 'running'
  | 'stopping'

export type MinecraftVersionCategory = 'release' | 'snapshot' | 'old'

export interface MinecraftVersionSummary {
  id: string
  /** Значение type из манифеста: release, snapshot, old_beta, old_alpha. */
  type: string
  category: MinecraftVersionCategory
  releaseTime?: string
}

export interface MinecraftVersionList {
  latest: { release: string; snapshot: string }
  versions: MinecraftVersionSummary[]
}

export interface GameProgress {
  instanceId: string
  stage: MinecraftStage
  /** Общий прогресс 0..100. */
  percent: number
  /** Что именно качается/ставится (имя файла, версия Java). */
  detail?: string
  /** Установка файлов без запуска игры. */
  purpose?: 'launch' | 'install'
}

export type CrashKind =
  | 'out-of-memory'
  | 'java-version'
  | 'java-arguments'
  | 'java-missing'
  | 'graphics'
  | 'mods'
  | 'launch'
  | 'unknown'

export interface GameCrashInfo {
  kind: CrashKind
  /** Техническая выжимка из latest.log / crash-report. */
  details?: string
  logPath?: string
}

export interface GameExitInfo {
  instanceId: string
  exitCode: number | null
  crashed: boolean
  stoppedByUser: boolean
  /** Сколько секунд длился этот запуск. */
  playtimeSeconds: number
  crash?: GameCrashInfo
}

export interface GameLaunchResult {
  instanceId: string
  pid: number
  startedAt: number
}

export interface GameLogLine {
  instanceId: string
  line: string
  stream: 'stdout' | 'stderr'
}
