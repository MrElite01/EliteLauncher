import { app } from 'electron'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { markQuitting } from './app-state'
import { getDefaultInstancesDirectory } from './paths'
import { getSettings } from './store/settings'
import { AppException } from './utils/ipc'
import { logger } from './utils/logger'

/**
 * Полное удаление данных лаунчера.
 *
 * Почему через .bat: Windows не даёт удалить папку, пока процесс ещё держит файлы.
 * Скрипт ждёт 2 секунды после выхода, затем удаляет данные и (в собранной версии)
 * папку установки. Если установка в Program Files — запрашиваем UAC.
 *
 * В dev-режиме удаляем только тестовые папки в AppData и никогда не трогаем
 * папку проекта, даже если пользователь поменял instancesDirectory.
 */
export async function scheduleUninstall(): Promise<void> {
  try {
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
    const commands = [
      '@echo off',
      'setlocal',
      'timeout /t 2 /nobreak >nul',
      ...[...targets].map((target) => `rmdir /s /q "${target}" 2>nul`),
      'del "%~f0" 2>nul',
      `rmdir "${tempDirectory}" 2>nul`,
    ]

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
