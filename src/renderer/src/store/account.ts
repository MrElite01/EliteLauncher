import { create } from 'zustand'
import type {
  AccountSummary,
  AccountsSnapshot,
  ElyAddInput,
  OfflineAccountOptions,
  OfflineAccountResult,
} from '@shared/types/account'
import { ipc } from '../lib/ipc'

interface AccountStore {
  accounts: AccountSummary[]
  activeId: string | null
  current: AccountSummary | null
  loading: boolean

  load: () => Promise<void>
  addOffline: (name: string, options?: OfflineAccountOptions) => Promise<OfflineAccountResult>
  addEly: (input: ElyAddInput) => Promise<AccountsSnapshot>
  unlinkEly: (accountId: string) => Promise<AccountsSnapshot>
  reorder: (accountIds: string[]) => Promise<void>
  setActive: (accountId: string) => Promise<void>
  setElySkin: (accountId: string, enabled: boolean) => Promise<void>
  remove: (accountId: string) => Promise<void>
}

function snapshotState(
  snapshot: AccountsSnapshot,
): Pick<AccountStore, 'accounts' | 'activeId' | 'current'> {
  return {
    accounts: snapshot.accounts,
    activeId: snapshot.activeId,
    current: snapshot.accounts.find((account) => account.id === snapshot.activeId) ?? null,
  }
}

export const useAccountStore = create<AccountStore>((set) => ({
  accounts: [],
  activeId: null,
  current: null,
  loading: false,

  load: async () => {
    set({ loading: true })
    try {
      const snapshot = await ipc.accounts.list()
      set({ ...snapshotState(snapshot), loading: false })
    } catch (error) {
      set({ loading: false })
      throw error
    }
  },

  addOffline: async (name, options) => {
    const result = await ipc.accounts.addOffline(name, options)
    set(snapshotState(result.snapshot))
    return result
  },

  addEly: async (input) => {
    const snapshot = await ipc.accounts.addEly(input)
    set(snapshotState(snapshot))
    return snapshot
  },

  unlinkEly: async (accountId) => {
    const snapshot = await ipc.accounts.unlinkEly(accountId)
    set(snapshotState(snapshot))
    return snapshot
  },

  reorder: async (accountIds) => {
    const snapshot = await ipc.accounts.reorder(accountIds)
    set(snapshotState(snapshot))
  },

  setActive: async (accountId) => {
    const snapshot = await ipc.accounts.setActive(accountId)
    set(snapshotState(snapshot))
  },

  setElySkin: async (accountId, enabled) => {
    const snapshot = await ipc.accounts.setElySkin(accountId, enabled)
    set(snapshotState(snapshot))
  },

  remove: async (accountId) => {
    const snapshot = await ipc.accounts.remove(accountId)
    set(snapshotState(snapshot))
  },
}))
