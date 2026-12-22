import { create } from 'zustand'
import { ipc } from '../lib/ipc'

interface SkinEntry {
  dataUrl: string | null
  loading: boolean
  updatedAt: number
}

interface SkinStore {
  entries: Record<string, SkinEntry>
  /**
   * Загружает голову скина Ely.by и кэширует её в renderer.
   * Повторные вызовы для того же ника дедуплицируются.
   */
  load: (name: string, options?: { force?: boolean }) => Promise<void>
}

const CACHE_TTL_MS = 5 * 60_000
const NICKNAME_RE = /^[A-Za-z0-9_]{1,16}$/

const inflight = new Map<string, Promise<void>>()

/** Ключ кэша: ники Ely.by регистронезависимы. */
export function skinKey(name: string): string {
  return name.trim().toLowerCase()
}

export const useSkinStore = create<SkinStore>((set, get) => ({
  entries: {},

  load: async (rawName, options) => {
    const name = rawName.trim()
    if (!NICKNAME_RE.test(name)) return

    const key = skinKey(name)
    const force = options?.force === true
    const entry = get().entries[key]

    if (!force && entry) {
      if (entry.loading) return
      if (Date.now() - entry.updatedAt < CACHE_TTL_MS) return
    }

    const pending = inflight.get(key)
    if (pending) {
      if (!force) return pending
      // Форсированное обновление не должно теряться, если обычная загрузка уже идёт.
      return pending.then(() => get().load(name, { force: true }))
    }

    set((state) => ({
      entries: {
        ...state.entries,
        [key]: {
          dataUrl: entry?.dataUrl ?? null,
          loading: true,
          updatedAt: entry?.updatedAt ?? 0,
        },
      },
    }))

    const task = (async () => {
      try {
        const dataUrl = await ipc.accounts.skinPreview(name, force)
        set((state) => ({
          entries: {
            ...state.entries,
            [key]: { dataUrl, loading: false, updatedAt: Date.now() },
          },
        }))
      } catch {
        set((state) => ({
          entries: {
            ...state.entries,
            [key]: {
              dataUrl: entry?.dataUrl ?? null,
              loading: false,
              updatedAt: Date.now(),
            },
          },
        }))
      } finally {
        inflight.delete(key)
      }
    })()

    inflight.set(key, task)
    return task
  },
}))
