import { create } from 'zustand'

export type NotificationTone = 'success' | 'error' | 'info'

export interface StatusNotification {
  id: number
  tone: NotificationTone
  title: string
  description?: string
}

interface NotificationsStore {
  current: StatusNotification | null
  push: (tone: NotificationTone, title: string, description?: string) => void
  clear: () => void
}

let timer: number | undefined
let counter = 0

function stopTimer(): void {
  if (timer !== undefined) {
    window.clearTimeout(timer)
    timer = undefined
  }
}

export const useNotificationsStore = create<NotificationsStore>((set) => ({
  current: null,

  push: (tone, title, description) => {
    stopTimer()
    const item: StatusNotification = {
      id: ++counter,
      tone,
      title,
      description: description?.trim() || undefined,
    }
    set({ current: item })

    // Сообщение живёт в статус-баре 6 секунд и не перекрывает интерфейс.
    timer = window.setTimeout(() => {
      timer = undefined
      set({ current: null })
    }, 6000)
  },

  clear: () => {
    stopTimer()
    set({ current: null })
  },
}))

export const notify = {
  success: (title: string, description?: string): void =>
    useNotificationsStore.getState().push('success', title, description),
  error: (title: string, description?: string): void =>
    useNotificationsStore.getState().push('error', title, description),
  info: (title: string, description?: string): void =>
    useNotificationsStore.getState().push('info', title, description),
  clear: (): void => useNotificationsStore.getState().clear(),
}
