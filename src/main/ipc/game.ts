import { BrowserWindow } from '../tauri/runtime'
import { IPC } from '@shared/constants'
import type { JavaDetectionResult } from '@shared/types/minecraft'
import { setGameRunning } from '../app-state'
import { getSettings } from '../store/settings'
import { AppException, registerHandler } from '../utils/ipc'
import { logger } from '../utils/logger'
import { detectJava } from '../minecraft/java'
import {
  installInstanceGame,
  launchGame,
  runningInstanceId,
  stopGame,
  type GameEventSink,
} from '../minecraft/launcher'

export function registerGameHandlers(): void {
  registerHandler(IPC.game.setRunning, (_event, ...args) => {
    // Не доверяем флагу из renderer: он определяет, прятать ли окно в трей.
    // Синхронизируем глобальное состояние с реально запущенным процессом Java.
    const actual = runningInstanceId() !== null
    if (args[0] === true && !actual) {
      logger.warn('Renderer попытался выставить флаг игры без запущенного процесса')
    }
    setGameRunning(actual)
  })

  registerHandler(
    IPC.game.launch,
    async (_event, ...args) => launchGame(instanceIdArg(args[0]), args[1], createSink()),
    'GAME_FAILED',
  )

  registerHandler(
    IPC.game.install,
    async (_event, ...args) => installInstanceGame(instanceIdArg(args[0]), createSink()),
    'GAME_FAILED',
  )

  registerHandler(
    IPC.game.stop,
    async (_event, ...args) => {
      stopGame(instanceIdArg(args[0]), createSink())
    },
    'GAME_FAILED',
  )

  registerHandler(
    IPC.game.javaDetect,
    async (_event, ...args): Promise<JavaDetectionResult> => {
      const mcVersion = typeof args[0] === 'string' && args[0].trim() ? args[0].trim() : '1.21.1'
      return detectJava(getSettings().javaPath, mcVersion, { force: args[1] === true })
    },
    'JAVA_FAILED',
  )
}

function createSink(): GameEventSink {
  return {
    onProgress: (progress) => broadcast(IPC.game.progress, progress),
    onLog: (line) => {
      if (!getSettings().showGameLogsButton) return
      broadcast(IPC.game.log, line)
    },
    onExit: (info) => broadcast(IPC.game.exit, info),
  }
}

function broadcast(channel: string, payload: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(channel, payload)
  }
}

function instanceIdArg(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppException('VALIDATION_FAILED', 'Некорректный идентификатор версии.')
  }
  return value.trim()
}
