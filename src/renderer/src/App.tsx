import { useEffect } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { translate } from './i18n'
import { ipc } from './lib/ipc'
import { useHotkeys } from './hooks/useHotkeys'
import { useThemeSync } from './hooks/useTheme'
import { useAccountStore } from './store/account'
import { useBuildProgressStore } from './store/buildProgress'
import { useCustomIconsStore } from './store/customIcons'
import { useInstancesStore } from './store/instances'
import { useLaunchStore } from './store/launch'
import { useModLibraryStore } from './store/modLibrary'
import { useResourceDownloadsStore } from './store/resourceDownloads'
import { useSettingsStore } from './store/settings'
import { notify } from './store/notifications'
import { useSkinStore } from './store/skins'
import { useUiStore } from './store/ui'
import { useUpdaterStore } from './store/updater'
import { StatusBar } from './components/layout/StatusBar'
import { TitleBar } from './components/layout/TitleBar'
import { Toolbar } from './components/layout/Toolbar'
import { UpdateModal } from './components/layout/UpdateModal'
import { BuildImportProgressModal } from './components/instances/BuildImportProgressModal'
import { CreateInstanceModal } from './components/instances/CreateInstanceModal'
import { CreateShortcutModal } from './components/instances/CreateShortcutModal'
import { CopyInstanceModal } from './components/instances/CopyInstanceModal'
import { DeleteInstanceModal } from './components/instances/DeleteInstanceModal'
import { GroupManagerModal } from './components/instances/GroupManagerModal'
import { InstanceDetailsModal } from './components/instances/InstanceDetailsModal'
import { InstanceIconModal } from './components/instances/InstanceIconModal'
import { InstanceSettingsModal } from './components/instances/InstanceSettingsModal'
import { InstancesPage } from './pages/InstancesPage'
import SettingsPage from './pages/SettingsPage'

export default function App() {
  const view = useUiStore((state) => state.view)

  useThemeSync()
  useHotkeys()

  useEffect(() => {
    const boot = async (): Promise<void> => {
      const loaded = await useSettingsStore.getState().load()
      const accountsLoaded = await useAccountStore
        .getState()
        .load()
        .then(() => true)
        .catch(() => false)
      await useModLibraryStore
        .getState()
        .load()
        .catch(() => undefined)
      await useCustomIconsStore
        .getState()
        .load()
        .catch(() => undefined)

      const language = useSettingsStore.getState().settings.language
      if (!loaded) {
        notify.error(
          translate(language, 'settings.loadErrorTitle'),
          translate(language, 'settings.loadErrorDesc'),
        )
      }
      if (!accountsLoaded) {
        notify.error(translate(language, 'common.error'), translate(language, 'accounts.loadError'))
      }
    }

    void boot()
  }, [])

  // Скин на Ely.by меняется на сайте, поэтому при возврате в лаунчер
  // принудительно обновляем голову активного аккаунта.
  useEffect(() => {
    const refreshActiveSkin = (): void => {
      const account = useAccountStore.getState().current
      if (!account) return
      if (account.type !== 'ely' && account.useElySkin !== true) return
      void useSkinStore.getState().load(account.name, { force: true })
    }
    window.addEventListener('focus', refreshActiveSkin)
    return () => window.removeEventListener('focus', refreshActiveSkin)
  }, [])

  useEffect(() => {
    const prevent = (event: DragEvent): void => {
      if (Array.from(event.dataTransfer?.types ?? []).includes('Files')) {
        event.preventDefault()
      }
    }
    window.addEventListener('dragover', prevent)
    window.addEventListener('drop', prevent)
    return () => {
      window.removeEventListener('dragover', prevent)
      window.removeEventListener('drop', prevent)
    }
  }, [])

  useEffect(() => {
    const unsubscribeSettings = ipc.settings.onChanged((settings) => {
      useSettingsStore.getState().applyRemote(settings)
    })
    const unsubscribeNavigate = ipc.ui.onNavigate((target) => {
      useUiStore.getState().setView(target)
    })
    const unsubscribeGame = useLaunchStore.getState().bind()
    const unsubscribeUpdater = useUpdaterStore.getState().bind()
    const unsubscribeResourceDownloads = useResourceDownloadsStore.getState().bind()
    const unsubscribeBuildProgress = useBuildProgressStore.getState().bind()

    const unsubscribeLaunch = ipc.ui.onLaunchSelected(() => {
      const selectedId = useInstancesStore.getState().selectedId
      const language = useSettingsStore.getState().settings.language
      if (!selectedId) {
        notify.info(
          translate(language, 'instances.noSelection'),
          translate(language, 'instances.noSelectionDesc'),
        )
        return
      }
      useUiStore.getState().setView('instances')
      useLaunchStore.getState().play(selectedId)
    })

    return () => {
      unsubscribeSettings()
      unsubscribeNavigate()
      unsubscribeGame()
      unsubscribeUpdater()
      unsubscribeResourceDownloads()
      unsubscribeBuildProgress()
      unsubscribeLaunch()
    }
  }, [])

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-bg text-fg">
      <TitleBar />
      <Toolbar />

      <main className="relative min-h-0 flex-1 overflow-hidden">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={view}
            className="h-full"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12, ease: 'easeOut' }}
          >
            {view === 'instances' ? <InstancesPage /> : <SettingsPage />}
          </motion.div>
        </AnimatePresence>
      </main>

      <StatusBar />
      <CreateInstanceModal />
      <DeleteInstanceModal />
      <InstanceSettingsModal />
      <InstanceDetailsModal />
      <InstanceIconModal />
      <CreateShortcutModal />
      <CopyInstanceModal />
      <GroupManagerModal />
      <BuildImportProgressModal />
      <UpdateModal />
    </div>
  )
}
