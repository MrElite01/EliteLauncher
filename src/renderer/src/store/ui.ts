import { create } from 'zustand'
import type { AppView } from '@shared/constants'

interface UiStore {
  view: AppView
  setView: (view: AppView) => void

  createOpen: boolean
  openCreate: () => void
  closeCreate: () => void

  groupsOpen: boolean
  openGroups: () => void
  closeGroups: () => void

  settingsInstanceId: string | null
  openInstanceSettings: (id: string) => void
  closeInstanceSettings: () => void

  /** Запрос на переименование карточки (например, по горячей клавише). */
  renameInstanceId: string | null
  requestRename: (id: string) => void
  clearRenameRequest: () => void

  /** Запрос на открытие библиотеки ресурсов для версии. */
  libraryInstanceId: string | null
  requestLibrary: (id: string) => void
  clearLibraryRequest: () => void

  deleteInstanceId: string | null
  openDelete: (id: string) => void
  closeDelete: () => void

  detailsInstanceId: string | null
  openDetails: (id: string) => void
  closeDetails: () => void

  shortcutInstanceId: string | null
  openShortcut: (id: string) => void
  closeShortcut: () => void

  iconInstanceId: string | null
  openIcon: (id: string) => void
  closeIcon: () => void

  copyInstanceId: string | null
  openCopy: (id: string) => void
  closeCopy: () => void
}

export const useUiStore = create<UiStore>((set) => ({
  view: 'instances',
  setView: (view) => set({ view }),

  createOpen: false,
  openCreate: () => set({ createOpen: true }),
  closeCreate: () => set({ createOpen: false }),

  groupsOpen: false,
  openGroups: () => set({ groupsOpen: true }),
  closeGroups: () => set({ groupsOpen: false }),

  settingsInstanceId: null,
  openInstanceSettings: (id) => set({ settingsInstanceId: id }),
  closeInstanceSettings: () => set({ settingsInstanceId: null }),

  renameInstanceId: null,
  requestRename: (id) => set({ renameInstanceId: id }),
  clearRenameRequest: () => set({ renameInstanceId: null }),

  libraryInstanceId: null,
  requestLibrary: (id) => set({ libraryInstanceId: id }),
  clearLibraryRequest: () => set({ libraryInstanceId: null }),

  deleteInstanceId: null,
  openDelete: (id) => set({ deleteInstanceId: id }),
  closeDelete: () => set({ deleteInstanceId: null }),

  detailsInstanceId: null,
  openDetails: (id) => set({ detailsInstanceId: id }),
  closeDetails: () => set({ detailsInstanceId: null }),

  shortcutInstanceId: null,
  openShortcut: (id) => set({ shortcutInstanceId: id }),
  closeShortcut: () => set({ shortcutInstanceId: null }),

  iconInstanceId: null,
  openIcon: (id) => set({ iconInstanceId: id }),
  closeIcon: () => set({ iconInstanceId: null }),

  copyInstanceId: null,
  openCopy: (id) => set({ copyInstanceId: id }),
  closeCopy: () => set({ copyInstanceId: null }),
}))
