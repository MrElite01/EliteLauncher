import type { MouseEvent } from 'react'
import { FolderOpen, FolderPlus, Plus, Settings } from 'lucide-react'
import { useI18n } from '../../i18n'
import { describeError } from '../../lib/errors'
import { ipc } from '../../lib/ipc'
import { notify } from '../../store/notifications'
import { useUiStore } from '../../store/ui'
import { Button } from '../ui/Button'
import { AccountMenu } from './AccountMenu'
import { WindowControls } from './WindowControls'

export function Toolbar() {
  const { t } = useI18n()
  const view = useUiStore((state) => state.view)
  const setView = useUiStore((state) => state.setView)
  const openCreate = useUiStore((state) => state.openCreate)
  const openGroups = useUiStore((state) => state.openGroups)

  const handleCreate = (): void => {
    setView('instances')
    openCreate()
  }

  const handleOpenUserData = async (): Promise<void> => {
    try {
      await ipc.app.openUserData()
    } catch (error) {
      notify.error(t('common.error'), describeError(error, t))
    }
  }

  const handleDoubleClick = (event: MouseEvent<HTMLElement>): void => {
    if ((event.target as HTMLElement).closest('.no-drag')) return
    void ipc.window.toggleMaximize().catch(() => undefined)
  }

  return (
    <>
      <header
        onDoubleClick={handleDoubleClick}
        className="drag-region flex h-11 shrink-0 items-center gap-1 border-b border-border bg-surface px-2"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1 whitespace-nowrap">
          <Button
            variant="primary"
            size="sm"
            className="no-drag whitespace-nowrap"
            onClick={handleCreate}
          >
            <Plus size={14} />
            {t('toolbar.create')}
          </Button>
          <Button variant="ghost" size="sm" className="no-drag" onClick={openGroups}>
            <FolderPlus size={13} />
            {t('toolbar.groups')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="no-drag"
            onClick={() => void handleOpenUserData()}
            title={t('toolbar.foldersHint')}
          >
            <FolderOpen size={13} />
            {t('toolbar.folders')}
          </Button>
          <Button
            variant={view === 'settings' ? 'secondary' : 'ghost'}
            size="sm"
            className="no-drag"
            onClick={() => setView(view === 'settings' ? 'instances' : 'settings')}
          >
            <Settings size={13} />
            {t('toolbar.settings')}
          </Button>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <AccountMenu />
          <div className="no-drag h-5 w-px bg-border" />
          <WindowControls />
        </div>
      </header>
    </>
  )
}
