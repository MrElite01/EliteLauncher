import { app } from './tauri/runtime'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { markQuitting } from './app-state'
import { stopAllGamesAndWait } from './minecraft/launcher'
import { getDefaultInstancesDirectory } from './paths'
import { getSettings } from './store/settings'
import { AppException } from './utils/ipc'
import { logger } from './utils/logger'

/** Сколько секунд скрипт удаления ждёт выхода лаунчера/повторяет попытки. */
const SCRIPT_WAIT_LAUNCHER_SEC = 30
const DELETE_RETRIES = 15

let pendingUninstall: Promise<void> | null = null

/**
 * Полное удаление данных лаунчера.
 *
 * Почему через .bat: Windows не даёт удалить папку, пока процесс ещё держит файлы.
 * Перед запуском скрипта дожидаемся остановки игры, затем скрипт ждёт выхода
 * процесса лаунчера, с повторами удаляет данные и (в собранной версии) папку
 * установки. Если установка в Program Files — запрашиваем UAC.
 *
 * В dev-режиме удаляем только тестовые папки в AppData и никогда не трогаем
 * папку проекта, даже если пользователь поменял instancesDirectory.
 */
export function scheduleUninstall(): Promise<void> {
  if (!pendingUninstall) {
    pendingUninstall = runUninstall().catch((error: unknown) => {
      pendingUninstall = null
      throw error
    })
  }
  return pendingUninstall
}

async function runUninstall(): Promise<void> {
  try {
    // Сначала завершаем игру и установки: иначе Java-процесс продолжит держать
    // файлы инстанса и удаление не сможет убрать папку.
    try {
      await stopAllGamesAndWait(10_000)
    } catch (error) {
      logger.warn('Не удалось дождаться завершения игры перед удалением', error)
    }

    const userData = app.getPath('userData')
    const instancesDirectory = getSettings().instancesDirectory
    const defaultInstances = getDefaultInstancesDirectory()
    const projectDirectory = app.getAppPath()
    const installDirectory = path.dirname(app.getPath('exe'))

    const targets = new Set<string>([userData])
    if (
      isSamePath(instancesDirectory, defaultInstances) ||
      isInside(instancesDirectory, userData)
    ) {
      targets.add(instancesDirectory)
    }

    if (!app.isPackaged) {
      // Защита от случайного удаления исходников при npm run dev.
      if (isSamePath(projectDirectory, userData) || isInside(userData, projectDirectory)) {
        throw new AppException(
          'UNINSTALL_FAILED',
          'Удаление остановлено: папка данных совпадает с папкой проекта.',
        )
      }
    } else {
      // В собранной версии удаляем папку установки, но только если это
      // действительно папка установки (есть uninstaller), а не случайная
      // папка вроде Downloads или рабочий стол, откуда запустили portable exe.
      if (await isSafeInstallDirectory(installDirectory, userData, instancesDirectory)) {
        targets.add(installDirectory)
      } else {
        logger.warn(
          'Папка установки не будет удалена: не найдено признаков установки',
          installDirectory,
        )
      }
    }

    const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'elite-uninstall-'))
    const scriptPath = path.join(tempDirectory, 'uninstall-elite.bat')
    const commands = buildUninstallScript([...targets], tempDirectory)

    await fs.writeFile(scriptPath, commands.join('\r\n'), 'utf8')

    const needsElevation = app.isPackaged && isProtectedDirectory(installDirectory)
    if (needsElevation) {
      const quotedScript = scriptPath.replace(/'/g, "''")
      const command = `Start-Process -FilePath 'cmd.exe' -ArgumentList '/c ""${quotedScript}""' -Verb RunAs`
      spawn('powershell.exe', ['-NoProfile', '-Command', command], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref()
    } else {
      spawn('cmd.exe', ['/c', scriptPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref()
    }

    logger.info('Запланировано полное удаление EliteLauncher', {
      targets: [...targets],
      elevated: needsElevation,
      dev: !app.isPackaged,
    })

    markQuitting()
    setTimeout(() => app.quit(), 150)
  } catch (error) {
    if (error instanceof AppException) throw error
    throw new AppException(
      'UNINSTALL_FAILED',
      'Не удалось запустить удаление EliteLauncher.',
      error instanceof Error ? error.message : String(error),
    )
  }
}

/**
 * `%` в batch-файле раскрывается даже внутри кавычек, поэтому экранируем его
 * удвоением. Остальные спецсимволы внутри "..." безопасны.
 */
function escapeBatchPath(value: string): string {
  return value.replace(/%/g, '%%')
}

function buildUninstallScript(targets: string[], tempDirectory: string): string[] {
  const lines = [
    '@echo off',
    'setlocal',
    // Ждём выхода процесса лаунчера: после него Electron отпускает файлы userData.
    `powershell.exe -NoProfile -NonInteractive -Command "Wait-Process -Id ${process.pid} -Timeout ${SCRIPT_WAIT_LAUNCHER_SEC} -ErrorAction SilentlyContinue" >nul 2>&1`,
    'timeout /t 1 /nobreak >nul',
  ]

  targets.forEach((target, index) => {
    const quoted = `"${escapeBatchPath(target)}"`
    lines.push(
      'set "ELITE_TRIES=0"',
      `:delete_${index}`,
      `if not exist ${quoted} goto done_${index}`,
      `rmdir /s /q ${quoted} >nul 2>&1`,
      `if not exist ${quoted} goto done_${index}`,
      'set /a ELITE_TRIES+=1',
      `if %ELITE_TRIES% GEQ ${DELETE_RETRIES} goto done_${index}`,
      'timeout /t 1 /nobreak >nul',
      `goto delete_${index}`,
      `:done_${index}`,
    )
  })

  // Самобат-удаление: (goto) закрывает файл скрипта, после чего его можно удалить
  // вместе с временной папкой.
  lines.push(
    `(goto) 2>nul & del /f /q "%~f0" >nul 2>&1 & rmdir /s /q "${escapeBatchPath(tempDirectory)}" >nul 2>&1`,
  )
  return lines
}

function isSamePath(a: string, b: string): boolean {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
}

/**
 * Удалять папку установки можно только если:
 * - это не корень диска;
 * - в ней есть uninstaller (NSIS-установка);
 * - она не содержит пользовательские данные/папку версий.
 */
async function isSafeInstallDirectory(
  directory: string,
  userData: string,
  instancesDirectory: string,
): Promise<boolean> {
  const resolved = path.resolve(directory)
  if (resolved === path.parse(resolved).root) return false
  if (isSamePath(resolved, userData) || isInside(userData, resolved)) return false
  if (isSamePath(resolved, instancesDirectory) || isInside(instancesDirectory, resolved)) {
    return false
  }

  const entries = await fs.readdir(resolved).catch(() => [])
  return entries.some((name) => /^uninstall.*\.exe$/i.test(name))
}

function isInside(child: string, parent: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child))
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

function isProtectedDirectory(directory: string): boolean {
  const protectedRoots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.toLowerCase())
  const normalized = path.resolve(directory).toLowerCase()
  return protectedRoots.some((root) => normalized === root || normalized.startsWith(`${root}\\`))
}
