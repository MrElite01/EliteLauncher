import { create } from 'zustand'
import type { BuildProgressStage, Instance, LoaderType } from '@shared/types/instance'
import { ipc } from '../lib/ipc'

export interface BuildJobMeta {
  taskId: string
  instanceId: string
  instanceName: string
  mcVersion: string
  loader: LoaderType
}

export type BuildJobStatus = 'queued' | 'active' | 'done' | 'error'

export interface BuildJob extends BuildJobMeta {
  buildName?: string
  stage: BuildProgressStage
  percent: number
  detail?: string
  status: BuildJobStatus
  error?: string
  /** Установка приостановлена пользователем. */
  paused: boolean
  updatedAt: number
}

interface BuildProgressStore {
  /** Все сборки текущей операции: одна версия или сразу несколько. */
  jobs: BuildJob[]
  /** Окно прогресса видно, пока пользователь сам его не закрыл. */
  visible: boolean
  /** Пользователь закрыл окно — установка продолжается в фоне. */
  dismissed: boolean
  /** Подписка на прогресс из main-процесса. */
  bind: () => () => void
  /** Зарегистрировать сборки до старта установки (окно откроется с первым прогрессом). */
  enqueue: (metas: BuildJobMeta[]) => void
  /** Завершить задачу; когда незавершённых не осталось, окно закрывается. */
  complete: (taskId: string, error?: string) => void
  /** Приостановить установку сборки. */
  pause: (taskId: string) => Promise<void>
  /** Продолжить приостановленную установку сборки. */
  resume: (taskId: string) => Promise<void>
  /** Отменить установку сборки и убрать её из списка. */
  cancel: (taskId: string) => Promise<void>
  /** Скрыть окно, не прерывая установку в фоне. */
  dismiss: () => void
}

export function buildJobMeta(taskId: string, instance: Instance): BuildJobMeta {
  return {
    taskId,
    instanceId: instance.id,
    instanceName: instance.name,
    mcVersion: instance.mcVersion,
    loader: instance.loader,
  }
}

export const useBuildProgressStore = create<BuildProgressStore>((set, get) => ({
  jobs: [],
  visible: false,
  dismissed: false,

  bind: () => {
    return ipc.instances.onBuildProgress((progress) => {
      set((state) => {
        const index = state.jobs.findIndex((job) => job.taskId === progress.taskId)
        if (index < 0) return state
        const current = state.jobs[index]
        if (!current || current.status === 'done' || current.status === 'error') return state
        const jobs = state.jobs.slice()
        jobs[index] = {
          ...current,
          ...(progress.buildName ? { buildName: progress.buildName } : {}),
          stage: progress.stage,
          percent: progress.percent,
          ...(progress.detail ? { detail: progress.detail } : { detail: undefined }),
          status: 'active',
          paused: progress.paused ?? current.paused,
          updatedAt: Date.now(),
        }
        return {
          ...state,
          jobs,
          // Повторные события фоновой установки не должны заново открывать
          // окно, которое пользователь уже закрыл.
          visible: state.dismissed ? state.visible : true,
        }
      })
    })
  },

  enqueue: (metas) =>
    set((state) => {
      const pending = state.jobs.filter((job) => job.status === 'queued' || job.status === 'active')
      const known = new Set(pending.map((job) => job.taskId))
      const now = Date.now()
      const added = metas
        .filter((meta) => !known.has(meta.taskId))
        .map<BuildJob>((meta) => ({
          ...meta,
          stage: 'preparing',
          percent: 0,
          status: 'queued',
          paused: false,
          updatedAt: now,
        }))
      return {
        jobs: [...pending, ...added],
        visible: false,
        dismissed: false,
      }
    }),

  complete: (taskId, error) =>
    set((state) => {
      const index = state.jobs.findIndex((job) => job.taskId === taskId)
      if (index < 0) return state
      const current = state.jobs[index]
      if (!current) return state
      const jobs = state.jobs.slice()
      jobs[index] = error
        ? { ...current, status: 'error', error, paused: false, updatedAt: Date.now() }
        : {
            ...current,
            status: 'done',
            percent: 100,
            detail: undefined,
            error: undefined,
            paused: false,
            updatedAt: Date.now(),
          }
      const pending = jobs.some((job) => job.status === 'queued' || job.status === 'active')
      if (!pending) return { jobs: [], visible: false, dismissed: false }
      return { ...state, jobs }
    }),

  pause: async (taskId) => {
    const job = get().jobs.find((item) => item.taskId === taskId)
    if (!job || job.paused || (job.status !== 'queued' && job.status !== 'active')) return
    const paused = await ipc.instances.buildPause(taskId)
    if (!paused) return
    set((state) => {
      const index = state.jobs.findIndex((item) => item.taskId === taskId)
      if (index < 0) return state
      const current = state.jobs[index]
      if (!current) return state
      const jobs = state.jobs.slice()
      jobs[index] = { ...current, paused: true }
      return { ...state, jobs }
    })
  },

  resume: async (taskId) => {
    const job = get().jobs.find((item) => item.taskId === taskId)
    if (!job || !job.paused) return
    const resumed = await ipc.instances.buildResume(taskId)
    if (!resumed) return
    set((state) => {
      const index = state.jobs.findIndex((item) => item.taskId === taskId)
      if (index < 0) return state
      const current = state.jobs[index]
      if (!current) return state
      const jobs = state.jobs.slice()
      jobs[index] = { ...current, paused: false }
      return { ...state, jobs }
    })
  },

  cancel: async (taskId) => {
    const job = get().jobs.find((item) => item.taskId === taskId)
    if (!job) return
    try {
      await ipc.instances.buildCancel(taskId)
    } finally {
      set((state) => {
        if (!state.jobs.some((item) => item.taskId === taskId)) return state
        const jobs = state.jobs.filter((item) => item.taskId !== taskId)
        const pending = jobs.some((job) => job.status === 'queued' || job.status === 'active')
        if (!pending) return { jobs: [], visible: false, dismissed: false }
        return { ...state, jobs }
      })
    }
  },

  dismiss: () => set({ visible: false, dismissed: true }),
}))

export function createBuildTaskId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `build-${Date.now()}-${Math.random().toString(36).slice(2)}`
  )
}
