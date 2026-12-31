import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { app } from '../tauri/runtime'
import type {
  GameCrashInfo,
  GameExitInfo,
  GameLaunchResult,
  GameLogLine,
  GameProgress,
} from '@shared/types/minecraft'
import type { Instance } from '@shared/types/instance'
import type { LaunchAccount } from '@shared/types/account'
import { getLaunchAccount } from '../accounts/launch'
import { setGameRunning } from '../app-state'
import {
  ensureOptiFineForgeCompatibility,
  instancePath,
  readInstanceById,
  updateInstance,
} from '../instances/instanceScanner'
import { getResourcesPath } from '../paths'
import { getSettings } from '../store/settings'
import { recordGameLaunch } from '../store/stats'
import { AppException } from '../utils/ipc'
import { logger } from '../utils/logger'
import { getMainWindow, showMainWindow } from '../window'
import { analyzeGameCrash } from './crash'
import {
  LaunchCancelledError,
  createCancellation,
  isLaunchCancelled,
  runWithCancellation,
  type Cancellation,
} from './cancel'
import { ensureJava } from './java'
import { installGame, isRuleAllowed, type ArgumentEntry, type InstalledGame } from './installer'
import {
  resolveMinecraftLanguage,
  supportsLanguageArgument,
  syncMinecraftLanguage,
} from './gameLanguage'

/**
 * Небольшой Java-загрузчик из ресурсов лаунчера. Он отдаёт OptiFine
 * ресурсы ванильного jar через системный ClassLoader, но не позволяет
 * классам из этого jar перекрыть классы игрового модуля Forge.
 */
const OPTIFINE_LOADER_JAR_NAME = 'elite-optifine-loader.jar'
const OPTIFINE_LOADER_CLASS = 'elite.optifine.ResourceSystemClassLoader'
const OPTIFINE_RESOURCE_PROPERTY = 'elite.resource.classpath'

function optifineLoaderPath(): string {
  return path.join(getResourcesPath(), 'forge', OPTIFINE_LOADER_JAR_NAME)
}

/** Forge 1.17–1.21.x, где OptiFine работает как ModLauncher-трансформер. */
function isForgeOptifineRuntime(instance: Instance): boolean {
  if (instance.loader !== 'forge') return false
  const match = /^1\.(\d+)/.exec(instance.mcVersion)
  if (!match?.[1]) return false
  const minor = Number(match[1])
  return minor >= 17 && minor <= 21
}

/**
 * На Windows запускаем игру через javaw.exe, если он есть рядом с java.exe.
 * java.exe — консольная программа, и при spawn с windowsHide:true Windows
 * скрывает её первое окно: LWJGL 2 (Minecraft до 1.13) создаёт окно через
 * ShowWindow(SW_SHOWDEFAULT) и остаётся невидимым. javaw.exe — GUI-процесс,
 * его окно показывается нормально, а консоль не мелькает.
 */
function gameJavaExecutable(javaPath: string): string {
  if (process.platform !== 'win32') return javaPath
  if (path.basename(javaPath).toLowerCase() !== 'java.exe') return javaPath
  const javaw = path.join(path.dirname(javaPath), 'javaw.exe')
  try {
    return fs.statSync(javaw).isFile() ? javaw : javaPath
  } catch {
    return javaPath
  }
}

function hasOptiFineMod(gameDirectory: string): boolean {
  try {
    return fs
      .readdirSync(path.join(gameDirectory, 'mods'), { withFileTypes: true })
      .some((entry) => entry.isFile() && /^optifine.*\.jar$/i.test(entry.name))
  } catch {
    return false
  }
}

export interface GameEventSink {
  onProgress: (progress: GameProgress) => void
  onLog: (line: GameLogLine) => void
  onExit: (info: GameExitInfo) => void
}

interface ActiveGame {
  instance: Instance
  child: ChildProcess
  startedAt: number
  stopping: boolean
  finalized: boolean
  /** Игра действительно создала окно (а не просто стартовала Java). */
  ready: boolean
  readyTimer: NodeJS.Timeout | null
  logStream: fs.WriteStream
  logPath: string
  stdoutBuffer: string
  stderrBuffer: string
  stdoutDecoder: StringDecoder
  stderrDecoder: StringDecoder
  /** Сбрасывает декодеры и недописанные строки лога (вызывается один раз). */
  flushLogs?: () => void
  /** Единственный промис финализации: дубли вызовов ждут его завершения. */
  finalizePromise: Promise<void> | null
  /** Уже запрошена финализация (exit/close/error). */
  finalizeScheduled: boolean
  /** Буферы логов уже сброшены в поток. */
  logsFlushed: boolean
  finalizeDone: Promise<void>
  finalizeDoneResolve: () => void
}

const GAME_READY_PATTERN =
  /Backend library: LWJGL|LWJGL Version:|Created: \d+x\d+|OpenAL initialized|Sound engine started/i
const GAME_READY_FALLBACK_MS = 75_000

interface GameOperation {
  instanceId: string
  mode: 'launch' | 'install'
  cancelled: boolean
  cancellation: Cancellation
}

let active: ActiveGame | null = null
/**
 * Активные установки и подготовки к запуску. Раньше здесь была одна
 * операция на весь лаунчер, из-за чего нельзя было скачивать две версии
 * одновременно. Теперь операции независимы, а запуск игры по-прежнему
 * ограничен одним процессом через `active`.
 */
const operations = new Map<string, GameOperation>()

/**
 * Скачивает игру при необходимости, собирает аргументы и запускает Java.
 * Возвращает управление после spawn — прогресс и логи идут событиями.
 */
export async function launchGame(
  instanceId: string,
  rawOptions: unknown,
  sink: GameEventSink,
): Promise<GameLaunchResult> {
  const launchOptions = normalizeLaunchOptions(rawOptions)
  if (active) {
    throw new AppException(
      'GAME_FAILED',
      active.instance.id === instanceId
        ? 'Эта версия уже запущена.'
        : 'Сначала остановите текущую игру.',
    )
  }
  if (activeLaunchOperation()) {
    throw new AppException('GAME_FAILED', 'Другая версия уже готовится к запуску.')
  }
  const pending = operations.get(instanceId)
  if (pending) {
    throw new AppException(
      'GAME_FAILED',
      pending.mode === 'install'
        ? 'Эта версия устанавливается. Дождитесь окончания установки.'
        : 'Эта версия уже готовится к запуску.',
    )
  }

  // Резервируем слот запуска синхронно, до любых await: иначе два
  // одновременных запроса успели бы пройти проверку и запустить две игры.
  const current = beginOperation(instanceId, 'launch')

  try {
    const initialInstance = await readInstanceById(instanceId)
    if (!initialInstance) throw new AppException('GAME_FAILED', 'Версия не найдена.')

    const account = await getLaunchAccount(launchOptions.accountId)
    const settings = getSettings()
    const minecraftDirectory = path.join(instancePath(instanceId), '.minecraft')

    const report = (stage: GameProgress['stage'], percent: number, detail?: string): void => {
      assertNotCancelled(current)
      sink.onProgress({ instanceId, stage, percent: clampPercent(percent), detail })
    }

    const run = async (): Promise<GameLaunchResult> => {
      let instance = initialInstance
      // Forge 1.20.1 47.4.x несовместим с OptiFine: если OptiFine уже лежит
      // в mods, переустанавливаем Forge на совместимую сборку до запуска.
      const migrated = await ensureOptiFineForgeCompatibility(instanceId, (percent, detail) => {
        report('downloading-libraries', 0.5 + percent * 0.04, detail ?? 'Подготовка Forge')
      })
      if (migrated) instance = migrated

      report('checking-java', 0, `Minecraft ${instance.mcVersion}`)
      const java = await ensureJava(
        instance.mcVersion,
        settings.javaPath,
        (percent, detail, downloading = true) => {
          if (downloading) {
            report('downloading-java', 1 + percent * 0.17, detail)
          } else {
            report('checking-java', 2, detail)
          }
        },
        settings.downloadMirror,
      )
      assertNotCancelled(current)

      const installed = await installGame(
        instance,
        settings.downloadMirror,
        (stage, percent, detail) => {
          report(stage, 18 + percent * 0.79, detail)
        },
        { fast: true },
      )
      assertNotCancelled(current)

      const minecraftLanguage = resolveMinecraftLanguage(
        settings.language,
        settings.syncMinecraftLanguage,
      )
      await syncMinecraftLanguage(minecraftDirectory, instance.mcVersion, minecraftLanguage)
      // Аргумент --fullscreen не все версии применяют к уже существующему
      // options.txt, поэтому синхронизируем значение напрямую.
      await syncFullscreenOption(minecraftDirectory, settings.defaultFullscreen)

      // Скины Ely.by работают через официальный патч authlib, который
      // применяется в installGame. Javaagent больше не нужен.
      const args = buildLaunchArguments(
        instance,
        installed,
        settings,
        account,
        minecraftDirectory,
        launchOptions.server,
        minecraftLanguage,
      )
      report('launching', 98, java.path)

      const startedAt = Date.now()
      await updateInstance(instanceId, { lastLaunch: startedAt }).catch((error: unknown) => {
        logger.warn('Не удалось сохранить время запуска', error)
      })

      // Лог открываем ДО spawn: после spawn не должно быть ни одного await до
      // навешивания обработчиков exit/error. Иначе мгновенно упавший процесс
      // успевает выйти до подписки, и active навсегда остаётся занятым.
      const logDirectory = path.join(instancePath(instanceId), 'logs')
      await fsp.mkdir(logDirectory, { recursive: true }).catch(() => undefined)
      const logPath = path.join(logDirectory, 'latest-launch.log')
      assertNotCancelled(current)
      if (current.cancellation.signal.aborted) throw new LaunchCancelledError()

      const logStream = fs.createWriteStream(logPath, {
        flags: 'w',
      })
      // Ошибка записи лога (нет места, файл занят) не должна ронять main-процесс.
      logStream.on('error', (error) => {
        logger.warn('Не удалось записать лог запуска Minecraft', error)
      })

      // Последняя точка отмены перед spawn. Дальше всё выполняется синхронно,
      // поэтому отмена не может «проскочить» между проверкой и spawn.
      if (current.cancelled || current.cancellation.signal.aborted) {
        logStream.destroy()
        throw new LaunchCancelledError()
      }
      const gameJava = gameJavaExecutable(java.path)
      const legacyLwjgl = !installed.versionJson.arguments?.jvm?.length
      const child = spawn(gameJava, args, {
        cwd: minecraftDirectory,
        // Для javaw.exe консоли нет, поэтому скрывать нечего. А для legacy
        // LWJGL 2 (1.12.2 и старше) windowsHide:true вместе с --fullscreen
        // заставляет Windows свернуть окно игры при старте.
        windowsHide: !(gameJava !== java.path || legacyLwjgl),
        stdio: ['ignore', 'pipe', 'pipe'],
        // FML 1.5.2 ищет свои библиотеки в %APPDATA%/.minecraft/lib и не
        // учитывает --gameDir. Подменяем APPDATA для процесса игры, чтобы
        // deobfuscation_data_1.5.2.zip читался из папки этого инстанса.
        env:
          instance.loader === 'forge' && instance.mcVersion === '1.5.2'
            ? { ...process.env, APPDATA: instancePath(instanceId) }
            : process.env,
      })
      if (current.cancelled || current.cancellation.signal.aborted) {
        // Отмена пришла ровно в момент spawn (например, из синхронного
        // обработчика выше): игру запускать нельзя.
        child.kill()
        logStream.destroy()
        throw new LaunchCancelledError()
      }

      let resolveFinalize: () => void = () => undefined
      const finalizeDone = new Promise<void>((resolve) => {
        resolveFinalize = resolve
      })

      const game: ActiveGame = {
        instance,
        child,
        startedAt,
        stopping: false,
        finalized: false,
        ready: false,
        readyTimer: null,
        logStream,
        logPath,
        stdoutBuffer: '',
        stderrBuffer: '',
        stdoutDecoder: new StringDecoder('utf8'),
        stderrDecoder: new StringDecoder('utf8'),
        finalizePromise: null,
        finalizeScheduled: false,
        logsFlushed: false,
        finalizeDone,
        finalizeDoneResolve: resolveFinalize,
      }
      active = game
      setGameRunning(true)
      // Игра уже запущена: дальнейшая отмена относится к процессу, а не к
      // подготовке. Убираем операцию, чтобы stopGame останавливал игру.
      if (operations.get(instanceId) === current) operations.delete(instanceId)
      try {
        recordGameLaunch(instance, startedAt)
      } catch (error) {
        logger.warn('Не удалось сохранить статистику запуска', error)
      }

      const onReady = (): void => {
        if (game.ready || game.finalized || game.stopping) return
        game.ready = true
        if (game.readyTimer) {
          clearTimeout(game.readyTimer)
          game.readyTimer = null
        }
        hideLauncherForGame()
        sink.onProgress({
          instanceId,
          stage: 'running',
          percent: 100,
          detail: `PID ${child.pid ?? '—'}`,
        })
      }
      // Подписки на stdout/stderr и exit/error навешиваются синхронно сразу
      // после spawn — до первого await.
      attachLogs(game, sink, onReady)
      game.readyTimer = setTimeout(() => {
        if (game.ready || game.finalized || game.stopping) return
        game.readyTimer = null
        onReady()
      }, GAME_READY_FALLBACK_MS)

      const finishGame = (code: number | null, forcedCrash: GameCrashInfo | undefined): void => {
        if (game.finalizePromise) return
        game.finalizeScheduled = true
        game.finalizePromise = (async () => {
          // Дожидаемся, пока дочерние потоки отдадут весь вывод и закроются
          // (с ограничением, чтобы не зависнуть на grandchildren-процессах).
          await waitForChildStreams(game.child, 1500)
          if (game.readyTimer) {
            clearTimeout(game.readyTimer)
            game.readyTimer = null
          }
          await finalizeGame(game, code, sink, forcedCrash)
        })().finally(() => game.finalizeDoneResolve())
        // Исключения финализации не должны превращаться в unhandled rejection.
        void game.finalizePromise.catch((error: unknown) => {
          logger.warn('Ошибка финализации запуска Minecraft', error)
        })
      }
      child.once('error', (error) => {
        logger.error('Не удалось запустить Java', error)
        finishGame(null, {
          kind: 'java-missing',
          details: error.message,
        })
      })
      child.once('exit', (code) => {
        finishGame(code, undefined)
      })
      // close гарантирует закрытие stdio; если exit уже запустил финализацию,
      // повторный вызов — no-op.
      child.once('close', (code) => {
        finishGame(code, undefined)
      })

      void updateInstance(instanceId, { lastLaunch: startedAt }).catch((error: unknown) => {
        logger.warn('Не удалось сохранить время запуска', error)
      })

      sink.onProgress({
        instanceId,
        stage: 'starting-game',
        percent: 99,
        detail: 'Ожидание окна Minecraft',
      })
      logger.info(`Minecraft запущен: ${instance.name}`, {
        pid: child.pid,
        java: java.path,
        memory: `${settings.minMemoryMb}–${settings.maxMemoryMb} МБ`,
      })

      return {
        instanceId,
        pid: child.pid ?? -1,
        startedAt,
      }
    }

    return await runWithCancellation(current.cancellation.signal, run)
  } catch (error) {
    if (current.cancelled || isLaunchCancelled(error)) {
      throw new AppException('GAME_FAILED', 'Запуск отменён.')
    }
    throw error
  } finally {
    if (operations.get(instanceId) === current) operations.delete(instanceId)
  }
}

/** Устанавливает игровые файлы без запуска. */
export async function installInstanceGame(instanceId: string, sink: GameEventSink): Promise<void> {
  if (active?.instance.id === instanceId) {
    throw new AppException('GAME_FAILED', 'Сначала остановите запущенную игру.')
  }
  if (operations.has(instanceId)) {
    throw new AppException('GAME_FAILED', 'Эта версия уже готовится или устанавливается.')
  }

  // Резервируем версию синхронно, до await: две одновременные установки
  // одной версии писали бы файлы в одну папку.
  const current = beginOperation(instanceId, 'install')

  try {
    const instance = await readInstanceById(instanceId)
    if (!instance) throw new AppException('GAME_FAILED', 'Версия не найдена.')

    const settings = getSettings()
    const report = (stage: GameProgress['stage'], percent: number, detail?: string): void => {
      assertNotCancelled(current)
      sink.onProgress({
        instanceId,
        stage,
        percent: clampPercent(percent),
        detail,
        purpose: 'install',
      })
    }

    const run = async (): Promise<void> => {
      report('checking-java', 0, `Minecraft ${instance.mcVersion}`)
      await ensureJava(
        instance.mcVersion,
        settings.javaPath,
        (percent, detail, downloading = true) => {
          if (downloading) {
            report('downloading-java', 1 + percent * 0.17, detail)
          } else {
            report('checking-java', 2, detail)
          }
        },
        settings.downloadMirror,
      )
      assertNotCancelled(current)

      await installGame(instance, settings.downloadMirror, (stage, percent, detail) => {
        report(stage, 18 + percent * 0.79, detail)
      })
      assertNotCancelled(current)
    }

    await runWithCancellation(current.cancellation.signal, run)
  } catch (error) {
    if (current.cancelled || isLaunchCancelled(error)) {
      // Отмена не удаляет уже скачанные файлы: следующая установка
      // продолжит с того же места, пропустив готовые файлы.
      throw new AppException('GAME_FAILED', 'Установка отменена.')
    }
    throw error
  } finally {
    if (operations.get(instanceId) === current) operations.delete(instanceId)
  }
}

/**
 * Занята ли версия игрой или установкой. Удаление такой версии запрещено,
 * иначе папка может быть удалена посреди записи файлов.
 */
export function isInstanceInUse(instanceId: string): boolean {
  return active?.instance.id === instanceId || operations.has(instanceId)
}

/** ID версии, которая действительно запущена (процесс Java жив). */
export function runningInstanceId(): string | null {
  return active?.instance.id ?? null
}

/** Останавливает игру или отменяет установку/подготовку этой версии. */
export function stopGame(instanceId: string, sink: GameEventSink): void {
  const current = operations.get(instanceId)
  if (current) {
    current.cancelled = true
    // Прерываем HTTP-запросы и ожидания только этой операции: параллельные
    // установки других версий продолжают работать.
    current.cancellation.cancel()
    sink.onProgress({
      instanceId,
      stage: 'stopping',
      percent: 0,
      detail: current.mode === 'install' ? 'Установка отменена' : 'Загрузка отменена',
      purpose: current.mode,
    })
    return
  }

  const game = active
  if (!game || game.instance.id !== instanceId) return
  if (game.stopping) return

  game.stopping = true
  sink.onProgress({
    instanceId,
    stage: 'stopping',
    percent: 100,
    detail: 'Останавливаем игру',
  })
  logger.info(`Остановка Minecraft: ${game.instance.name}`, { pid: game.child.pid })

  if (process.platform === 'win32' && game.child.pid) {
    execFile(
      'taskkill',
      ['/PID', String(game.child.pid), '/T', '/F'],
      { windowsHide: true },
      (error) => {
        if (error) game.child.kill()
      },
    )
  } else {
    game.child.kill('SIGTERM')
  }
}

/** Завершает все дочерние Java-процессы при выходе лаунчера. */
export async function shutdownGames(): Promise<void> {
  for (const operation of operations.values()) {
    operation.cancelled = true
    operation.cancellation.cancel()
  }
  const game = active
  if (!game) return
  game.stopping = true
  if (process.platform === 'win32' && game.child.pid) {
    // Ждём taskkill, иначе лаунчер успеет выйти, а Java останется жить.
    await new Promise<void>((resolve) => {
      execFile(
        'taskkill',
        ['/PID', String(game.child.pid), '/T', '/F'],
        { windowsHide: true, timeout: 5000 },
        () => resolve(),
      )
    })
  } else {
    game.child.kill('SIGKILL')
  }

  // Даём finalizeGame дописать статистику и закрыть лог, но не держим
  // завершение лаунчера бесконечно, если игра почему-то не ответила.
  await Promise.race([game.finalizeDone, new Promise<void>((resolve) => setTimeout(resolve, 7000))])
}

/** Останавливает все игры и ждёт завершения финализации (для удаления/выхода). */
export async function stopAllGamesAndWait(timeoutMs = 10_000): Promise<void> {
  let timer: NodeJS.Timeout | null = null
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, timeoutMs))
  })
  await Promise.race([shutdownGames(), timeout])
  if (timer) clearTimeout(timer)
}

/** Есть ли запущенная игра или активная установка/подготовка запуска. */
export function isGameBusy(): boolean {
  return Boolean(active) || operations.size > 0
}

function beginOperation(instanceId: string, mode: 'launch' | 'install'): GameOperation {
  const operation: GameOperation = {
    instanceId,
    mode,
    cancelled: false,
    cancellation: createCancellation(),
  }
  operations.set(instanceId, operation)
  return operation
}

/** Идёт ли подготовка запуска какой-либо версии. */
function activeLaunchOperation(): GameOperation | null {
  for (const operation of operations.values()) {
    if (operation.mode === 'launch') return operation
  }
  return null
}

function assertNotCancelled(token: { cancelled: boolean }): void {
  if (token.cancelled) {
    throw new LaunchCancelledError()
  }
}

/**
 * Приводит options.txt к выбранному в настройках полноэкранному режиму.
 *
 * Современный Minecraft берёт fullscreen именно из options.txt, а не из
 * аргумента --fullscreen. Кроме того, при `startedCleanly:false` (игра была
 * закрыта аварийно) он принудительно сбрасывает полноэкранный режим. Поэтому
 * перед запуском синхронизируем оба ключа, иначе настройка «не работает».
 */
async function syncFullscreenOption(gameDirectory: string, fullscreen: boolean): Promise<void> {
  try {
    const optionsPath = path.join(gameDirectory, 'options.txt')
    let content = ''
    let exists = true
    try {
      content = await fsp.readFile(optionsPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      exists = false
    }

    // Выключенный режим по умолчанию и так false — не создаём файл ради него.
    if (!fullscreen && !exists) return

    const upsert = (text: string, key: string, value: string): string => {
      const pattern = new RegExp(`^${key}:.*$`, 'm')
      if (pattern.test(text)) return text.replace(pattern, `${key}:${value}`)
      const separator = text.length > 0 && !text.endsWith('\n') ? '\n' : ''
      return `${text}${separator}${key}:${value}\n`
    }

    let next = upsert(content, 'fullscreen', fullscreen ? 'true' : 'false')
    // Иначе игра посчитает прошлый запуск аварийным и сбросит fullscreen.
    if (fullscreen) next = upsert(next, 'startedCleanly', 'true')
    if (next === content) return

    await fsp.mkdir(gameDirectory, { recursive: true })
    await fsp.writeFile(optionsPath, next, 'utf8')
  } catch (error) {
    logger.warn('Не удалось применить полноэкранный режим в options.txt', error)
  }
}

interface NormalizedLaunchOptions {
  accountId?: string
  server?: string
}

function normalizeLaunchOptions(raw: unknown): NormalizedLaunchOptions {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const value = raw as { accountId?: unknown; server?: unknown }
  return {
    accountId:
      typeof value.accountId === 'string' && value.accountId.trim()
        ? value.accountId.trim()
        : undefined,
    server:
      typeof value.server === 'string' && value.server.trim() ? value.server.trim() : undefined,
  }
}

/** Собирает JVM- и game-аргументы по правилам версии 1.13+. */
function buildLaunchArguments(
  instance: Instance,
  installed: InstalledGame,
  settings: ReturnType<typeof getSettings>,
  account: LaunchAccount,
  gameDirectory: string,
  server: string | undefined,
  minecraftLanguage: string,
): string[] {
  const version = installed.versionJson
  if (!version.mainClass) {
    throw new AppException('GAME_FAILED', 'В профиле версии нет mainClass.')
  }

  const minMemory = instance.minMemoryMb ?? settings.minMemoryMb
  const maxMemory = instance.maxMemoryMb ?? settings.maxMemoryMb
  const customArgs = splitArguments(instance.jvmArgs ?? settings.jvmArgs)
  const optifineLoaderEnabled =
    isForgeOptifineRuntime(instance) &&
    hasOptiFineMod(gameDirectory) &&
    fs.existsSync(optifineLoaderPath())
  const classpathEntries = [...installed.classpath]
  if (optifineLoaderEnabled) classpathEntries.push(optifineLoaderPath())
  const classpath = [...new Set(classpathEntries)].join(path.delimiter)
  const assetIndexId = installed.assetIndexId
  // Окно игры настраивается глобально — параметры версии его больше не
  // переопределяют.
  const fullscreen = settings.defaultFullscreen
  const gameWidth = settings.defaultGameWidth
  const gameHeight = settings.defaultGameHeight

  const replacements: Record<string, string> = {
    auth_player_name: account.name,
    auth_session: account.accessToken,
    version_name: installed.versionId,
    game_directory: gameDirectory,
    game_assets: installed.gameAssetsDirectory,
    assets_root: installed.assetsDirectory,
    assets_index_name: assetIndexId,
    auth_uuid: account.uuid,
    auth_access_token: account.accessToken,
    user_type: account.userType,
    version_type: version.type ?? 'release',
    natives_directory: installed.nativesDirectory,
    launcher_name: 'EliteLauncher',
    launcher_version: app.getVersion(),
    classpath,
    classpath_separator: path.delimiter,
    library_directory: path.join(gameDirectory, 'libraries'),
    resolution_width: String(gameWidth || 854),
    resolution_height: String(gameHeight || 480),
    user_properties: '{}',
    clientid: '',
    auth_xuid: account.xuid ?? '',
  }

  const jvmArgs: string[] = [`-Xms${minMemory}M`, `-Xmx${maxMemory}M`]

  const versionJvm = resolveArguments(version.arguments?.jvm, replacements)
  if (versionJvm.length > 0) {
    jvmArgs.push(...versionJvm)
    // OptiFine на Forge 1.17–1.21.x требует ресурсы ванильного jar, но не
    // его классы. Загрузчик из resources/forge отдаёт их системному
    // ClassLoader только как ресурсы. Сам загрузчик лежит в classpath,
    // поэтому BootstrapLauncher (Forge 1.20.1) не должен строить из него
    // модуль — добавляем его имя в ignoreList.
    if (optifineLoaderEnabled) {
      const prefix = '-DignoreList='
      const ignoreIndex = jvmArgs.findIndex((arg) => arg.startsWith(prefix))
      if (ignoreIndex >= 0) {
        const helperName = path.basename(optifineLoaderPath())
        const current = jvmArgs[ignoreIndex]!.slice(prefix.length)
        const entries = current ? current.split(',') : []
        if (!entries.some((entry) => entry && helperName.startsWith(entry))) {
          jvmArgs[ignoreIndex] = `${prefix}${current ? `${current},` : ''}${helperName}`
        }
      }
    }
  } else {
    jvmArgs.push(`-Djava.library.path=${installed.nativesDirectory}`, '-cp', classpath)
  }

  if (optifineLoaderEnabled) {
    jvmArgs.push(
      `-Djava.system.class.loader=${OPTIFINE_LOADER_CLASS}`,
      `-D${OPTIFINE_RESOURCE_PROPERTY}=${installed.clientJar}`,
    )
  }

  if (installed.logging) {
    jvmArgs.push(installed.logging.argument.replaceAll('${path}', installed.logging.path))
  }

  // Java 8u321+ запрещает SHA-1 подписи JAR, а клиенты 1.6.x и 1.7.2
  // подписаны SHA-1. FML из-за этого считает official client.jar повреждённым.
  // Разрешаем SHA-1 только для JAR в процессе игры; сам client.jar
  // по-прежнему сверяется по SHA1 из манифеста Mojang.
  const legacyJavaSecurity =
    instance.loader === 'forge' &&
    (/^1\.6(?:\.|$)/.test(instance.mcVersion) || /^1\.7\.2(?:$|[.-])/.test(instance.mcVersion))
  if (legacyJavaSecurity) {
    jvmArgs.push(
      `-Djava.security.properties=${path.join(getResourcesPath(), 'legacy-java.security')}`,
      '-Dfml.ignoreInvalidMinecraftCertificates=true',
    )
  }

  jvmArgs.push(
    '-Dminecraft.launcher.brand=EliteLauncher',
    `-Dminecraft.launcher.version=${app.getVersion()}`,
    ...customArgs,
  )

  // Патч Ely.by по умолчанию ищет скин по нику на серверах без текстур.
  // Если пользователь выключил «Использовать скин Ely.by», отключаем это.
  if (account.useElySkin === false) {
    jvmArgs.push('-Dely.authlib.fetchMissingSkinsByUsername=false')
  }

  const gameArgs =
    version.arguments?.game && version.arguments.game.length > 0
      ? resolveArguments(version.arguments.game, replacements)
      : splitArguments(substitute(version.minecraftArguments ?? '', replacements))

  ensureArgumentPair(gameArgs, '--username', account.name)
  ensureArgumentPair(gameArgs, '--version', installed.versionId)
  ensureArgumentPair(gameArgs, '--gameDir', gameDirectory)
  ensureArgumentPair(gameArgs, '--assetsDir', installed.gameAssetsDirectory)
  ensureArgumentPair(gameArgs, '--assetIndex', assetIndexId)
  ensureArgumentPair(gameArgs, '--uuid', account.uuid)
  ensureArgumentPair(gameArgs, '--accessToken', account.accessToken)
  ensureArgumentPair(gameArgs, '--userType', account.userType)
  ensureArgumentPair(gameArgs, '--versionType', version.type ?? 'release')
  // Старые версии (1.7.10, 1.8) перезаписывают options.txt, поэтому язык
  // дублируется аргументом запуска — он работает для всех версий 1.6+.
  // В 1.5.2 русского языка в jar нет, и --lang приводит к падению.
  if (supportsLanguageArgument(instance.mcVersion)) {
    ensureArgumentPair(gameArgs, '--lang', minecraftLanguage)
  }

  if (server?.trim()) {
    const target = splitServerAddress(server)
    if (target.host) {
      ensureArgumentPair(gameArgs, '--server', target.host)
      if (target.port) ensureArgumentPair(gameArgs, '--port', target.port)
    }
  }

  const legacyLaunchWrapper = usesLegacyLaunchWrapper(version)

  // Окно игры: параметры версии переопределяют глобальные настройки.
  //
  // В полноэкранном режиме размер окна не передаём. Современный Minecraft
  // при наличии --width/--height выходит из полноэкранного режима и открывает
  // окно ровно этого размера, из-за чего настройка «на весь экран» не работала.
  if (fullscreen) {
    removeArgumentPair(gameArgs, '--width')
    removeArgumentPair(gameArgs, '--height')
    while (gameArgs.includes('--fullscreen')) removeArgumentPair(gameArgs, '--fullscreen')
    if (legacyLaunchWrapper) {
      // FMLTweaker (Forge до 1.13, LaunchWrapper) разбирает аргументы как пары
      // «флаг + значение». Одиночный --fullscreen перед другим флагом он
      // превращает в --fullscreen="" и теряет следующий флаг (например,
      // --username), а в конце списка теряет сам флаг. Передаём значение
      // явно: FMLTweaker сохранит пару --fullscreen true, а Minecraft Main
      // воспримет --fullscreen как логический флаг, а true проигнорирует.
      gameArgs.unshift('--fullscreen', 'true')
    } else {
      // Ставим --fullscreen в начало, а не в конец списка: так его точно
      // увидят и современные загрузчики, и Minecraft Main.
      gameArgs.unshift('--fullscreen')
      // Forge и NeoForge до появления окна игры показывают своё окно загрузки
      // (early display). Разворачиваем его сразу, чтобы перед полноэкранным
      // Minecraft не мелькало маленькое окно 854×480.
      if (!gameArgs.includes('--earlywindow.maximized')) {
        gameArgs.push('--earlywindow.maximized')
      }
    }
  } else if (gameWidth > 0 && gameHeight > 0) {
    ensureArgumentPair(gameArgs, '--width', String(gameWidth))
    ensureArgumentPair(gameArgs, '--height', String(gameHeight))
  }
  const extraGameArgs = splitArguments(instance.gameArgs ?? '')
  if (extraGameArgs.length > 0) {
    gameArgs.push(...extraGameArgs)
  }
  if (legacyLaunchWrapper) pairLegacyBooleanFlags(gameArgs)

  return [...jvmArgs, version.mainClass, ...gameArgs]
}

/** Прячет лаунчер, пока игра запущена (глобальная настройка). */
function hideLauncherForGame(): void {
  const hide = getSettings().defaultHideLauncher
  if (!hide) return
  const window = getMainWindow()
  if (window && !window.isDestroyed()) window.hide()
}

function splitServerAddress(value: string): { host: string; port?: string } {
  const trimmed = value.trim()
  if (!trimmed) return { host: '' }

  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']')
    if (end > 1) {
      const host = trimmed.slice(1, end)
      const rest = trimmed.slice(end + 1)
      return rest.startsWith(':') ? { host, port: rest.slice(1) } : { host }
    }
  }

  const lastColon = trimmed.lastIndexOf(':')
  if (lastColon > 0 && trimmed.indexOf(':') === lastColon) {
    const port = trimmed.slice(lastColon + 1)
    if (/^\d{1,5}$/.test(port)) return { host: trimmed.slice(0, lastColon), port }
  }
  return { host: trimmed }
}

function resolveArguments(
  entries: ArgumentEntry[] | undefined,
  replacements: Record<string, string>,
): string[] {
  if (!entries) return []
  const result: string[] = []
  for (const entry of entries) {
    if (typeof entry === 'string') {
      result.push(substitute(entry, replacements))
      continue
    }
    if (!isRuleAllowed(entry.rules)) continue
    const values = Array.isArray(entry.value) ? entry.value : [entry.value]
    for (const value of values) result.push(substitute(value, replacements))
  }
  return result
}

function substitute(value: string, replacements: Record<string, string>): string {
  return value.replace(/\$\{([^}]+)\}/g, (match, key: string) => replacements[key] ?? match)
}

function ensureArgumentPair(args: string[], flag: string, value: string): void {
  const index = args.indexOf(flag)
  if (index >= 0) {
    // Если подстановка пустого значения схлопнулась при разбиении строки
    // legacy-аргументов, следующим токеном может оказаться другой флаг.
    // Вставляем значение перед ним, а не затираем его.
    const next = args[index + 1]
    if (next === undefined || next.startsWith('--')) args.splice(index + 1, 0, value)
    else args[index + 1] = value
    return
  }
  args.push(flag, value)
}

/** Профиль запускается через legacy LaunchWrapper (Forge до 1.13, OptiFine и др.). */
function usesLegacyLaunchWrapper(version: InstalledGame['versionJson']): boolean {
  const mainClass = version.mainClass ?? ''
  return (
    mainClass === 'net.minecraft.launchwrapper.Launch' ||
    mainClass.startsWith('net.minecraft.launchwrapper.')
  )
}

/** Логические флаги Minecraft Main, которые FMLTweaker тоже разбирает как пары. */
const LEGACY_BOOLEAN_FLAGS = new Set(['--fullscreen', '--demo', '--checkGlErrors'])

/**
 * FMLTweaker ждёт после каждого флага значение. Одиночный логический флаг
 * (например, --demo из пользовательских аргументов) он теряет или склеивает
 * со следующим флагом. Добавляем явное true, чтобы флаг дошёл до игры.
 */
function pairLegacyBooleanFlags(args: string[]): void {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (!arg || !LEGACY_BOOLEAN_FLAGS.has(arg)) continue
    const next = args[index + 1]
    if (next === undefined || next.startsWith('-')) {
      args.splice(index + 1, 0, 'true')
    }
    index += 1
  }
}

/** Убирает аргумент и его значение (если оно есть и не похоже на флаг). */
function removeArgumentPair(args: string[], flag: string): void {
  const index = args.indexOf(flag)
  if (index < 0) return
  const next = args[index + 1]
  const removeCount = next !== undefined && !next.startsWith('--') ? 2 : 1
  args.splice(index, removeCount)
}

function splitArguments(value: string): string[] {
  const result: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null

  for (const char of value) {
    if (quote) {
      if (char === quote) quote = null
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (/\s/.test(char)) {
      if (current) {
        result.push(current)
        current = ''
      }
      continue
    }
    current += char
  }
  if (current) result.push(current)
  return result
}

function waitForStreamEnd(stream: NodeJS.ReadableStream | null | undefined): Promise<void> {
  const readable = stream as
    (NodeJS.ReadableStream & { readableEnded?: boolean; destroyed?: boolean }) | null | undefined
  if (!readable || readable.readableEnded || readable.destroyed) return Promise.resolve()
  return new Promise((resolve) => {
    const done = (): void => {
      readable.removeListener('end', done)
      readable.removeListener('close', done)
      readable.removeListener('error', done)
      resolve()
    }
    readable.once('end', done)
    readable.once('close', done)
    readable.once('error', done)
  })
}

/** Ждёт закрытия stdout/stderr процесса, но не дольше timeoutMs. */
async function waitForChildStreams(child: ChildProcess, timeoutMs: number): Promise<void> {
  const streams = Promise.all([waitForStreamEnd(child.stdout), waitForStreamEnd(child.stderr)])
  let timer: NodeJS.Timeout | null = null
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs)
  })
  await Promise.race([streams, timeout])
  if (timer) clearTimeout(timer)
}

function attachLogs(game: ActiveGame, sink: GameEventSink, onReady: () => void): void {
  const emitLine = (line: string, stream: 'stdout' | 'stderr'): void => {
    const trimmed = line.trimEnd()
    if (!trimmed) return
    sink.onLog({ instanceId: game.instance.id, line: trimmed.slice(0, 5000), stream })
    game.logStream.write(`${trimmed}\n`)
    console.log(`[Minecraft ${game.instance.name}] ${trimmed}`)

    // Загрузчики и сама игра пишут эту строку при создании окна/контекста.
    if (!game.ready && GAME_READY_PATTERN.test(trimmed)) onReady()
  }

  const appendText = (gameState: ActiveGame, text: string, stream: 'stdout' | 'stderr'): void => {
    if (!text) return
    const key = stream === 'stdout' ? 'stdoutBuffer' : 'stderrBuffer'
    const combined = `${gameState[key]}${text}`
    const lines = combined.split(/\r?\n/)
    gameState[key] = lines.pop() ?? ''
    for (const line of lines) emitLine(line, stream)
  }

  game.stdoutDecoder = new StringDecoder('utf8')
  game.stderrDecoder = new StringDecoder('utf8')

  const handle = (chunk: Buffer | string, stream: 'stdout' | 'stderr'): void => {
    const decoder = stream === 'stdout' ? game.stdoutDecoder : game.stderrDecoder
    const text = typeof chunk === 'string' ? chunk : decoder.write(chunk)
    appendText(game, text, stream)
  }

  game.child.stdout?.on('data', (chunk: Buffer) => handle(chunk, 'stdout'))
  game.child.stderr?.on('data', (chunk: Buffer) => handle(chunk, 'stderr'))

  // Финальный декодер и недописанная строка без перевода строки не должны
  // теряться: это часто и есть последняя строка краша.
  game.flushLogs = (): void => {
    if (game.logsFlushed) return
    game.logsFlushed = true
    const tailOut = game.stdoutDecoder.end()
    const tailErr = game.stderrDecoder.end()
    appendText(game, tailOut, 'stdout')
    appendText(game, tailErr, 'stderr')
    if (game.stdoutBuffer) {
      emitLine(game.stdoutBuffer, 'stdout')
      game.stdoutBuffer = ''
    }
    if (game.stderrBuffer) {
      emitLine(game.stderrBuffer, 'stderr')
      game.stderrBuffer = ''
    }
  }
}

async function finalizeGame(
  game: ActiveGame,
  exitCode: number | null,
  sink: GameEventSink,
  forcedCrash: GameCrashInfo | undefined,
): Promise<void> {
  if (game.finalized) return
  game.finalized = true
  if (game.readyTimer) {
    clearTimeout(game.readyTimer)
    game.readyTimer = null
  }

  // Сначала сбрасываем декодеры/хвост лога и закрываем файл, чтобы анализ
  // краша видел полный лог, а не только то, что успело попасть на диск.
  try {
    game.flushLogs?.()
  } catch (error) {
    logger.warn('Не удалось сбросить буфер лога Minecraft', error)
  }
  await new Promise<void>((resolve) => {
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    try {
      game.logStream.end(done)
    } catch {
      done()
      return
    }
    setTimeout(done, 1500)
  })

  if (game.startedAt && Date.now() - game.startedAt < 3000 && !game.stopping) {
    // Процесс умер почти сразу — почти наверняка ошибка Java/аргументов.
    logger.warn('Minecraft завершился сразу после запуска', { exitCode })
  }

  const playtimeSeconds = Math.max(0, Math.round((Date.now() - game.startedAt) / 1000))
  const minecraftDirectory = path.join(instancePath(game.instance.id), '.minecraft')

  const crash = game.stopping
    ? undefined
    : (forcedCrash ??
      (await analyzeGameCrash(minecraftDirectory, exitCode, {
        logPath: game.logPath,
        startedAt: game.startedAt,
      })))

  const current = await readInstanceById(game.instance.id).catch(() => null)
  const total = (current?.playtimeSeconds ?? game.instance.playtimeSeconds) + playtimeSeconds

  await updateInstance(game.instance.id, {
    playtimeSeconds: total,
    lastLaunch: game.startedAt,
  }).catch((error: unknown) => logger.warn('Не удалось сохранить статистику игры', error))

  if (active === game) active = null
  setGameRunning(false)

  // Лог уже закрыт; отдаём событие выхода, иначе app.quit() оборвёт запись
  // и renderer не узнает о завершении/краше игры.
  sink.onExit({
    instanceId: game.instance.id,
    exitCode,
    crashed: Boolean(crash),
    stoppedByUser: game.stopping,
    playtimeSeconds,
    crash,
  })

  // Поведение лаунчера настраивается глобально: после выхода из игры он
  // либо возвращается, либо закрывается.
  const settings = getSettings()
  const closeOnExit = settings.defaultCloseOnExit
  const hideOnLaunch = settings.defaultHideLauncher
  if (closeOnExit) {
    app.quit()
  } else if (hideOnLaunch) {
    showMainWindow()
  }

  logger.info(`Minecraft завершился: ${game.instance.name}`, {
    exitCode,
    stopped: game.stopping,
    playtimeSeconds,
    crash: crash?.kind,
  })
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, Math.round(value)))
}
