import { create } from 'zustand'
import type {
  GameCrashInfo,
  GameExitInfo,
  GameLogLine,
  GameProgress,
  MinecraftStage,
} from '@shared/types/minecraft'
import { translate, type TranslationKey } from '../i18n'
import { ipc } from '../lib/ipc'
import { describeError } from '../lib/errors'
import { useInstancesStore } from './instances'
import { notify } from './notifications'
import { useSettingsStore } from './settings'

export type LaunchStage = MinecraftStage

const MAX_LOG_LINES = 500

interface LaunchStore {
  runningId: string | null
  /** Версии, которые сейчас скачиваются/устанавливаются (может быть несколько). */
  installingIds: string[]
  progress: Record<string, number>
  stage: Record<string, LaunchStage>
  logs: Record<string, string[]>
  crash: Record<string, GameCrashInfo | null>

  play: (id: string, options?: { server?: string }) => void
  install: (id: string) => void
  cancelInstall: (id: string) => void
  stop: (id: string) => void
  clearCrash: (id: string) => void
  bind: () => () => void
}

let unsubscribers: Array<() => void> | null = null
const cancelledInstallIds = new Set<string>()

export const useLaunchStore = create<LaunchStore>((set, get) => ({
  runningId: null,
  installingIds: [],
  progress: {},
  stage: {},
  logs: {},
  crash: {},

  play: (id, options) => {
    const state = get()
    if (state.runningId === id) return
    const language = useSettingsStore.getState().settings.language
    if (state.runningId) {
      notify.info(translate(language, 'game.busyTitle'), translate(language, 'game.busyDesc'))
      return
    }
    if (state.installingIds.includes(id)) {
      notify.info(
        translate(language, 'game.installingTitle'),
        translate(language, 'game.installingDesc'),
      )
      return
    }

    const instance = useInstancesStore.getState().instances.find((item) => item.id === id)
    if (!instance) return

    set((current) => ({
      runningId: id,
      progress: { ...current.progress, [id]: 0 },
      stage: { ...current.stage, [id]: 'checking-java' },
      logs: { ...current.logs, [id]: [] },
      crash: { ...current.crash, [id]: null },
    }))

    void ipc.game
      .launch(id, options?.server ? { server: options.server } : undefined)
      .then(() => {
        if (get().runningId !== id) return
        // Java-процесс запущен, но окно и моды ещё загружаются.
        // Финальный статус «Игра запущена» придёт отдельным событием,
        // когда игра действительно создаст окно.
        set((current) => ({
          progress: { ...current.progress, [id]: Math.max(current.progress[id] ?? 0, 99) },
          stage: {
            ...current.stage,
            [id]: current.stage[id] === 'running' ? 'running' : 'starting-game',
          },
        }))
      })
      .catch((error: unknown) => {
        const cancelled = get().stage[id] === 'stopping'
        set((current) => ({
          runningId: current.runningId === id ? null : current.runningId,
          progress: { ...current.progress, [id]: 0 },
          stage: { ...current.stage, [id]: 'checking-java' },
        }))
        useInstancesStore.getState().setRunning(id, false)

        const language = useSettingsStore.getState().settings.language
        if (cancelled) {
          notify.info(
            translate(language, 'game.cancelledTitle'),
            translate(language, 'game.cancelledDesc'),
          )
          return
        }
        notify.error(
          translate(language, 'game.failedTitle'),
          describeError(error, (key) => translate(language, key)),
        )
      })
  },

  install: (id) => {
    const state = get()
    if (state.installingIds.includes(id)) return
    if (state.runningId === id) {
      const language = useSettingsStore.getState().settings.language
      notify.info(translate(language, 'game.busyTitle'), translate(language, 'game.busyDesc'))
      return
    }

    const instance = useInstancesStore.getState().instances.find((item) => item.id === id)
    if (!instance) return

    set((current) => ({
      installingIds: current.installingIds.includes(id)
        ? current.installingIds
        : [...current.installingIds, id],
      progress: { ...current.progress, [id]: 0 },
      stage: { ...current.stage, [id]: 'checking-java' },
    }))
    cancelledInstallIds.delete(id)

    const language = useSettingsStore.getState().settings.language
    void ipc.game
      .install(id)
      .then(async () => {
        // Обновление списка может занять время; отмену проверяем уже после
        // него, иначе отмена во время refresh всё равно показала бы успех.
        await useInstancesStore
          .getState()
          .refresh()
          .catch(() => undefined)
        const cancelled = cancelledInstallIds.delete(id)
        set((current) => ({
          installingIds: current.installingIds.filter((item) => item !== id),
          progress: { ...current.progress, [id]: 0 },
        }))
        // Установку отменили, но IPC уже успел завершиться успехом:
        // не показываем успех и не запускаем игру автоматически.
        if (cancelled) return
        notify.success(
          translate(language, 'panel.installDoneTitle'),
          translate(language, 'panel.installDoneDesc', { name: instance.name }),
        )
        if (useSettingsStore.getState().settings.launchAfterInstall) {
          get().play(id)
        }
      })
      .catch((error: unknown) => {
        const cancelled = cancelledInstallIds.delete(id)
        set((current) => ({
          installingIds: current.installingIds.filter((item) => item !== id),
          progress: { ...current.progress, [id]: 0 },
          stage: { ...current.stage, [id]: 'checking-java' },
        }))
        if (cancelled) {
          notify.info(
            translate(language, 'game.cancelledTitle'),
            translate(language, 'game.cancelledDesc'),
          )
          return
        }
        notify.error(
          translate(language, 'panel.installError'),
          describeError(error, (key) => translate(language, key)),
        )
      })
  },

  cancelInstall: (id) => {
    if (!get().installingIds.includes(id)) return
    cancelledInstallIds.add(id)
    set((state) => ({ stage: { ...state.stage, [id]: 'stopping' } }))
    void ipc.game.stop(id).catch(() => undefined)
  },

  stop: (id) => {
    const state = get()
    // runningId мог не восстановиться после перезагрузки окна, но версия
    // всё ещё запущена — ориентируемся и на флаг running из списка версий.
    const instance = useInstancesStore.getState().instances.find((item) => item.id === id)
    if (state.runningId !== id && instance?.running !== true) return
    set((current) => ({ stage: { ...current.stage, [id]: 'stopping' } }))
    void ipc.game.stop(id).catch((error: unknown) => {
      const language = useSettingsStore.getState().settings.language
      notify.error(
        translate(language, 'common.error'),
        describeError(error, (key) => translate(language, key)),
      )
    })
  },

  clearCrash: (id) => {
    set((state) => ({ crash: { ...state.crash, [id]: null } }))
  },

  bind: () => {
    if (unsubscribers) return () => undefined

    const unsubscribeProgress = ipc.game.onProgress((progress: GameProgress) => {
      if (progress.purpose === 'install') {
        set((state) => {
          // Игнорируем опоздавшие события отменённой установки: иначе она
          // снова появилась бы в списке активных после завершения.
          if (!state.installingIds.includes(progress.instanceId)) return state
          return {
            installingIds: state.installingIds,
            progress: { ...state.progress, [progress.instanceId]: progress.percent },
            stage: { ...state.stage, [progress.instanceId]: progress.stage },
          }
        })
        return
      }

      // События прогресса запущенной игры не должны перехватывать runningId
      // у другой игры и не должны «воскрешать» уже завершённый запуск
      // запоздавшими пакетами.
      set((state) => {
        const current = state.runningId
        if (current !== null && current !== progress.instanceId) return state
        if (
          current === null &&
          progress.stage !== 'starting-game' &&
          progress.stage !== 'running'
        ) {
          return state
        }
        return {
          runningId: progress.instanceId,
          progress: { ...state.progress, [progress.instanceId]: progress.percent },
          stage: { ...state.stage, [progress.instanceId]: progress.stage },
        }
      })

      if (progress.stage === 'running') {
        useInstancesStore.getState().setRunning(progress.instanceId, true)
      }
    })

    const unsubscribeLog = ipc.game.onLog((entry: GameLogLine) => {
      // Логи собираются только при включённой настройке: выключено — фича
      // не работает и память не расходуется.
      if (!useSettingsStore.getState().settings.showGameLogsButton) return
      set((state) => {
        const existing = state.logs[entry.instanceId] ?? []
        const next = [...existing, entry.line]
        if (next.length > MAX_LOG_LINES) next.splice(0, next.length - MAX_LOG_LINES)
        return { logs: { ...state.logs, [entry.instanceId]: next } }
      })
    })

    const unsubscribeExit = ipc.game.onExit((info: GameExitInfo) => {
      const instance = useInstancesStore
        .getState()
        .instances.find((item) => item.id === info.instanceId)
      const language = useSettingsStore.getState().settings.language

      if (info.playtimeSeconds > 0) {
        useInstancesStore.getState().addPlaytime(info.instanceId, info.playtimeSeconds)
      }
      useInstancesStore.getState().setRunning(info.instanceId, false)

      set((state) => ({
        // Завершение старой игры не должно сбрасывать runningId другой,
        // уже запускаемой версии.
        runningId: state.runningId === info.instanceId ? null : state.runningId,
        progress: { ...state.progress, [info.instanceId]: 0 },
        stage: { ...state.stage, [info.instanceId]: 'checking-java' },
        crash: info.crash ? { ...state.crash, [info.instanceId]: info.crash } : state.crash,
      }))

      if (info.crash) {
        notify.error(
          translate(language, 'game.crashTitle', { name: instance?.name ?? '' }),
          translate(language, crashReasonKey(info.crash.kind)),
        )
        return
      }

      if (info.stoppedByUser) {
        notify.info(
          translate(language, 'instances.stoppedTitle'),
          translate(language, 'instances.stoppedDesc', { name: instance?.name ?? '' }),
        )
        return
      }

      notify.info(
        translate(language, 'game.exitedTitle'),
        translate(language, 'game.exitedDesc', { name: instance?.name ?? '' }),
      )
    })

    unsubscribers = [unsubscribeProgress, unsubscribeLog, unsubscribeExit]
    return () => {
      for (const unsubscribe of unsubscribers ?? []) unsubscribe()
      unsubscribers = null
    }
  },
}))

function crashReasonKey(kind: GameCrashInfo['kind']): TranslationKey {
  switch (kind) {
    case 'out-of-memory':
      return 'game.crash.oom'
    case 'java-version':
      return 'game.crash.javaVersion'
    case 'java-arguments':
      return 'game.crash.javaArguments'
    case 'java-missing':
      return 'game.crash.javaMissing'
    case 'graphics':
      return 'game.crash.graphics'
    case 'mods':
      return 'game.crash.mods'
    case 'launch':
      return 'game.crash.launch'
    default:
      return 'game.crash.unknown'
  }
}
