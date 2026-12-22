import { create } from 'zustand'
import type { UpdateState } from '@shared/types/updater'
import { ipc } from '../lib/ipc'

interface UpdaterStore {
  state: UpdateState
  visible: boolean
  check: () => Promise<UpdateState>
  download: () => Promise<void>
  install: () => Promise<void>
  dismiss: () => void
  bind: () => () => void
}

let unsubscribers: Array<() => void> | null = null

function shouldShow(state: UpdateState): boolean {
  return (
    state.status === 'available' ||
    state.status === 'downloading' ||
    state.status === 'downloaded' ||
    (state.status === 'error' && state.manual === true)
  )
}

export const useUpdaterStore = create<UpdaterStore>((set) => ({
  state: { status: 'idle' },
  visible: false,

  check: async () => {
    const state = await ipc.updater.check()
    set({ state, visible: shouldShow(state) })
    return state
  },

  download: async () => {
    set({ visible: true })
    await ipc.updater.download()
  },

  install: async () => {
    await ipc.updater.install()
  },

  dismiss: () => set({ visible: false }),

  bind: () => {
    if (unsubscribers) return () => undefined

    const unsubscribe = ipc.updater.onState((state) => {
      set((current) => ({
        state,
        visible: shouldShow(state) ? true : current.visible,
      }))
    })

    void ipc.updater
      .state()
      .then((state) => set({ state, visible: shouldShow(state) }))
      .catch(() => undefined)

    unsubscribers = [unsubscribe]
    return () => {
      for (const item of unsubscribers ?? []) item()
      unsubscribers = null
    }
  },
}))
