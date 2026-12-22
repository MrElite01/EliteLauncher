import { create } from 'zustand'
import type { ModLibraryEntry, ModLibrarySnapshot, ModrinthSearchHit } from '@shared/types/modrinth'
import { ipc } from '../lib/ipc'

interface ModLibraryStore {
  favorites: ModLibraryEntry[]
  pinned: ModLibraryEntry[]
  loaded: boolean

  load: () => Promise<void>
  toggleFavorite: (hit: ModrinthSearchHit) => Promise<void>
  togglePinned: (hit: ModrinthSearchHit) => Promise<void>
  renamePinned: (projectId: string, title: string) => Promise<void>
}

function applySnapshot(
  snapshot: ModLibrarySnapshot,
): Pick<ModLibraryStore, 'favorites' | 'pinned' | 'loaded'> {
  return {
    favorites: snapshot.favorites,
    pinned: snapshot.pinned,
    loaded: true,
  }
}

export const useModLibraryStore = create<ModLibraryStore>((set) => ({
  favorites: [],
  pinned: [],
  loaded: false,

  load: async () => {
    const snapshot = await ipc.mods.library()
    set(applySnapshot(snapshot))
  },

  toggleFavorite: async (hit) => {
    const snapshot = await ipc.mods.toggleFavorite(hit)
    set(applySnapshot(snapshot))
  },

  togglePinned: async (hit) => {
    const snapshot = await ipc.mods.togglePinned(hit)
    set(applySnapshot(snapshot))
  },

  renamePinned: async (projectId, title) => {
    const snapshot = await ipc.mods.renamePinned(projectId, title)
    set(applySnapshot(snapshot))
  },
}))
