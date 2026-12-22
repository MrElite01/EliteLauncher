import { create } from 'zustand'
import type { CustomIcon } from '@shared/types/icon'
import { ipc } from '../lib/ipc'

interface CustomIconsStore {
  icons: CustomIcon[]
  loaded: boolean
  loading: boolean
  load: () => Promise<void>
  add: () => Promise<CustomIcon | null>
  remove: (key: string) => Promise<void>
}

/** Пользовательские значки версий: загрузка, добавление и удаление. */
export const useCustomIconsStore = create<CustomIconsStore>((set, get) => ({
  icons: [],
  loaded: false,
  loading: false,

  load: async () => {
    if (get().loading) return
    set({ loading: true })
    try {
      const icons = await ipc.icons.list()
      set({ icons, loaded: true })
    } catch {
      set({ loaded: true })
    } finally {
      set({ loading: false })
    }
  },

  add: async () => {
    const icon = await ipc.icons.add()
    if (!icon) return null
    set((state) => ({
      icons: [...state.icons.filter((item) => item.key !== icon.key), icon],
      loaded: true,
    }))
    return icon
  },

  remove: async (key) => {
    await ipc.icons.remove(key)
    set((state) => ({ icons: state.icons.filter((icon) => icon.key !== key) }))
  },
}))
