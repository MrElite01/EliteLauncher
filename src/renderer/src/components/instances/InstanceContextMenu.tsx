import { useEffect, useRef, type ReactNode } from 'react'
import {
  Archive,
  Copy,
  FolderOpen,
  Info,
  Link2,
  Package,
  Palette,
  Pencil,
  Play,
  Settings2,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import { useI18n } from '../../i18n'
import { describeError } from '../../lib/errors'
import { ipc } from '../../lib/ipc'
import { cn } from '../../lib/utils'
import { useInstancesStore } from '../../store/instances'
import { useLaunchStore } from '../../store/launch'
import { notify } from '../../store/notifications'
import { useUiStore } from '../../store/ui'

export interface ContextMenuState {
  instanceId: string
  x: number
  y: number
}

export function InstanceContextMenu({
  state,
  onClose,
  onInstallMods,
  onRename,
}: {
  state: ContextMenuState | null
  onClose: () => void
  onInstallMods: (instanceId: string) => void
  onRename: (instanceId: string) => void
}) {
  const { t } = useI18n()
  const instances = useInstancesStore((store) => store.instances)
  const runningId = useLaunchStore((store) => store.runningId)
  const installingIds = useLaunchStore((store) => store.installingIds)
  const play = useLaunchStore((store) => store.play)
  const install = useLaunchStore((store) => store.install)
  const cancelInstall = useLaunchStore((store) => store.cancelInstall)
  const stop = useLaunchStore((store) => store.stop)
  const openInstanceSettings = useUiStore((store) => store.openInstanceSettings)
  const openDetails = useUiStore((store) => store.openDetails)
  const openShortcut = useUiStore((store) => store.openShortcut)
  const openIcon = useUiStore((store) => store.openIcon)
  const openCopy = useUiStore((store) => store.openCopy)
  const openDelete = useUiStore((store) => store.openDelete)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!state) return
    const onPointerDown = (event: PointerEvent): void => {
      if (!menuRef.current?.contains(event.target as Node)) onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onClose, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onClose, true)
    }
  }, [state, onClose])

  if (!state) return null

  const instance = instances.find((item) => item.id === state.instanceId)
  if (!instance) return null

  const active = runningId === instance.id || instance.running
  const installing = installingIds.includes(instance.id)
  const needsInstall = instance.imported !== true && !instance.installed && !active

  const openFolder = async (): Promise<void> => {
    try {
      await ipc.instances.openFolder(instance.id)
    } catch (error) {
      notify.error(t('panel.openFolderError'), describeError(error, t))
    }
  }

  const exportArchive = async (): Promise<void> => {
    try {
      const destination = await ipc.instances.exportArchive(instance.id)
      if (destination) {
        notify.success(t('panel.exportDoneTitle'), t('panel.exportDoneDesc'))
      }
    } catch (error) {
      notify.error(t('panel.exportError'), describeError(error, t))
    }
  }

  const width = 196
  const height = 430
  const left = Math.min(state.x, window.innerWidth - width - 8)
  const top = Math.min(state.y, window.innerHeight - height - 8)

  return (
    <div
      ref={menuRef}
      role="menu"
      style={{ left, top, width }}
      className="fixed z-[240] rounded border border-border bg-elevated p-1 shadow-2xl"
    >
      {installing ? (
        <MenuItem
          icon={<X size={13} />}
          label={t('panel.cancelInstallFull')}
          onClick={() => {
            cancelInstall(instance.id)
            onClose()
          }}
        />
      ) : (
        <MenuItem
          icon={
            active ? (
              <Square size={13} />
            ) : needsInstall ? (
              <Package size={13} />
            ) : (
              <Play size={13} />
            )
          }
          label={active ? t('context.stop') : needsInstall ? t('panel.install') : t('context.play')}
          onClick={() => {
            if (active) stop(instance.id)
            else if (needsInstall) install(instance.id)
            else play(instance.id)
            onClose()
          }}
        />
      )}
      <MenuItem
        icon={<Settings2 size={13} />}
        label={t('context.edit')}
        onClick={() => {
          openInstanceSettings(instance.id)
          onClose()
        }}
      />
      <MenuItem
        icon={<Pencil size={13} />}
        label={t('context.rename')}
        onClick={() => {
          onRename(instance.id)
          onClose()
        }}
      />
      <MenuItem
        icon={<Palette size={13} />}
        label={t('context.icon')}
        onClick={() => {
          openIcon(instance.id)
          onClose()
        }}
      />
      <MenuItem
        icon={<Info size={13} />}
        label={t('context.details')}
        onClick={() => {
          openDetails(instance.id)
          onClose()
        }}
      />
      <MenuItem
        icon={<Link2 size={13} />}
        label={t('panel.shortcut')}
        onClick={() => {
          openShortcut(instance.id)
          onClose()
        }}
      />
      <MenuItem
        icon={<Package size={13} />}
        label={t('context.modrinth')}
        onClick={() => {
          onInstallMods(instance.id)
          onClose()
        }}
      />
      <MenuItem
        icon={<FolderOpen size={13} />}
        label={t('context.openFolder')}
        onClick={() => {
          void openFolder()
          onClose()
        }}
      />
      <MenuItem
        icon={<Archive size={13} />}
        label={t('context.export')}
        onClick={() => {
          onClose()
          void exportArchive()
        }}
      />
      <MenuItem
        icon={<Copy size={13} />}
        label={t('context.copy')}
        onClick={() => {
          openCopy(instance.id)
          onClose()
        }}
      />

      <div className="my-1 h-px bg-border" />

      <MenuItem
        icon={<Trash2 size={13} />}
        label={t('context.delete')}
        danger
        onClick={() => {
          openDelete(instance.id)
          onClose()
        }}
      />
    </div>
  )
}

function MenuItem({
  icon,
  label,
  onClick,
  danger = false,
}: {
  icon: ReactNode
  label: string
  onClick: () => void
  danger?: boolean
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={cn(
        'focus-ring flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[11px] transition-colors',
        danger ? 'text-danger hover:bg-danger/10' : 'text-fg hover:bg-fg/[0.07]',
      )}
    >
      <span className="grid w-4 shrink-0 place-items-center text-muted">{icon}</span>
      {label}
    </button>
  )
}
