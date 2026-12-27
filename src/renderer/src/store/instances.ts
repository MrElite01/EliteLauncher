import { create } from 'zustand'
import type {
  CopyInstanceOptions,
  CreateInstanceInput,
  Instance,
  InstancePatch,
  LoaderType,
} from '@shared/types/instance'
import type { CreateInstanceResult } from '@shared/ipc'
import { ipc } from '../lib/ipc'

interface InstancesStore {
  instances: Instance[]
  selectedId: string | null
  scanning: boolean
  loaded: boolean

  select: (id: string | null) => void
  reorder: (dragId: string, targetId: string) => void
  reorderInstances: (
    orderedIds: string[],
    movedId: string,
    groupId: string,
    groupAssignments?: Record<string, string>,
  ) => Promise<void>
  addInstance: (input: CreateInstanceInput) => Promise<CreateInstanceResult>
  updateInstance: (id: string, patch: InstancePatch) => Promise<Instance>
  copyInstance: (id: string, options: CopyInstanceOptions) => Promise<Instance>
  removeInstance: (id: string) => Promise<Instance | null>
  installLoader: (id: string, loader: LoaderType, loaderVersion?: string) => Promise<Instance>
  moveToGroup: (id: string, groupId: string) => Promise<Instance>
  setRunning: (id: string, running: boolean) => void
  addPlaytime: (id: string, seconds: number) => void
  refresh: () => Promise<void>
}

function replace(instances: Instance[], updated: Instance): Instance[] {
  return instances.map((instance) =>
    instance.id === updated.id ? { ...updated, running: instance.running } : instance,
  )
}

/**
 * Источник истины — файловая система. Store только кэширует список,
 * полученный через типизированный IPC из main-процесса.
 */
export const useInstancesStore = create<InstancesStore>((set, get) => ({
  instances: [],
  selectedId: null,
  scanning: false,
  loaded: false,

  select: (selectedId) => set({ selectedId }),

  reorder: (dragId, targetId) => {
    if (dragId === targetId) return
    const ordered = [...get().instances].sort((a, b) => a.order - b.order)
    const from = ordered.findIndex((instance) => instance.id === dragId)
    const to = ordered.findIndex((instance) => instance.id === targetId)
    if (from < 0 || to < 0) return

    const [moved] = ordered.splice(from, 1)
    if (!moved) return
    ordered.splice(to, 0, moved)

    const instances = ordered.map((instance, index) => ({ ...instance, order: index }))
    set({ instances })
    void Promise.allSettled(
      instances.map((instance) => ipc.instances.update(instance.id, { order: instance.order })),
    )
  },

  reorderInstances: async (orderedIds, movedId, groupId, groupAssignments) => {
    const current = get().instances
    const byId = new Map(current.map((instance) => [instance.id, instance]))
    const seen = new Set<string>()
    const next: Instance[] = []

    for (const id of orderedIds) {
      const instance = byId.get(id)
      if (!instance || seen.has(id)) continue
      seen.add(id)
      const assigned = groupAssignments?.[id]
      next.push({
        ...instance,
        order: next.length,
        groupId: assigned ?? (id === movedId ? groupId : instance.groupId),
      })
    }

    // Инстансы, скрытые фильтром/поиском, сохраняем в конце.
    const hidden = current
      .filter((instance) => !seen.has(instance.id))
      .sort((a, b) => a.order - b.order)
    for (const instance of hidden) {
      next.push({ ...instance, order: next.length })
    }

    set({ instances: next })

    const updates = next.filter((instance) => {
      const previous = byId.get(instance.id)
      return (
        previous && (previous.order !== instance.order || previous.groupId !== instance.groupId)
      )
    })

    const results = await Promise.allSettled(
      updates.map((instance) =>
        ipc.instances.update(instance.id, {
          order: instance.order,
          groupId: instance.groupId ?? '',
        }),
      ),
    )
    const failed = results.find((result) => result.status === 'rejected')
    if (failed) {
      // Хотя бы одно сохранение не прошло: прежний порядок на диске мог
      // остаться частично — возвращаем и экран, и диск к состоянию до drag.
      set({ instances: current })
      await Promise.allSettled(
        updates.map((instance) => {
          const previous = byId.get(instance.id)
          if (!previous) return Promise.resolve()
          return ipc.instances.update(previous.id, {
            order: previous.order,
            groupId: previous.groupId ?? '',
          })
        }),
      )
      throw failed.reason instanceof Error
        ? failed.reason
        : new Error('Не удалось сохранить порядок версий.')
    }
  },

  addInstance: async (input) => {
    const result = await ipc.instances.create(input)
    set((state) => ({
      instances: [...state.instances, result.instance],
      selectedId: result.instance.id,
    }))
    return result
  },

  updateInstance: async (id, patch) => {
    const updated = await ipc.instances.update(id, patch)
    set((state) => ({ instances: replace(state.instances, updated) }))
    return updated
  },

  copyInstance: async (id, options) => {
    const created = await ipc.instances.copy(id, options)
    set((state) => ({
      instances: [...state.instances, created],
      selectedId: created.id,
    }))
    return created
  },

  removeInstance: async (id) => {
    const removed = get().instances.find((instance) => instance.id === id) ?? null
    if (!removed) return null

    await ipc.instances.remove(id)
    const instances = get().instances.filter((instance) => instance.id !== id)
    const selectedId = get().selectedId === id ? (instances[0]?.id ?? null) : get().selectedId
    set({ instances, selectedId })
    return removed
  },

  installLoader: async (id, loader, loaderVersion) => {
    const updated = await ipc.instances.setLoader(id, loader, loaderVersion)
    set((state) => ({ instances: replace(state.instances, updated) }))
    return updated
  },

  moveToGroup: async (id, groupId) => {
    const updated = await ipc.instances.update(id, { groupId })
    set((state) => ({ instances: replace(state.instances, updated) }))
    return updated
  },

  setRunning: (id, running) => {
    const lastLaunch = running ? Date.now() : undefined
    set((state) => ({
      instances: state.instances.map((instance) =>
        instance.id === id
          ? { ...instance, running, lastLaunch: lastLaunch ?? instance.lastLaunch }
          : instance,
      ),
    }))

    if (running) {
      void ipc.instances.update(id, { lastLaunch: Date.now() }).catch(() => undefined)
    }
  },

  addPlaytime: (id, seconds) => {
    const current = get().instances.find((instance) => instance.id === id)
    if (!current) return
    const playtimeSeconds = current.playtimeSeconds + Math.max(0, Math.round(seconds))
    set((state) => ({
      instances: state.instances.map((instance) =>
        instance.id === id ? { ...instance, playtimeSeconds } : instance,
      ),
    }))
    void ipc.instances.update(id, { playtimeSeconds }).catch(() => undefined)
  },

  refresh: async () => {
    set({ scanning: true })
    try {
      const scanned = await ipc.instances.scan()
      const instances = scanned.map((instance) => ({
        ...instance,
        // running приходит из main по фактическому Java-процессу.
        running: instance.running === true,
      }))
      const selectedId = get().selectedId
      set({
        instances,
        scanning: false,
        loaded: true,
        selectedId: instances.some((instance) => instance.id === selectedId)
          ? selectedId
          : (instances[0]?.id ?? null),
      })
    } catch (error) {
      set({ scanning: false, loaded: true })
      throw error
    }
  },
}))
