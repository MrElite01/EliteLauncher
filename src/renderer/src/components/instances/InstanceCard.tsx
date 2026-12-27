import { useEffect, useRef, useState } from 'react'
import type { DragEvent, MouseEvent } from 'react'
import { INSTANCE_NAME_MAX_LENGTH } from '@shared/constants'
import type { Instance } from '@shared/types/instance'
import type { CardSize } from '@shared/types/settings'
import { useI18n } from '../../i18n'
import { CARD_SIZE_STYLES } from '../../lib/cardSize'
import { LOADER_LABELS } from '../../lib/loaders'
import { cn } from '../../lib/utils'
import { useSettingsStore } from '../../store/settings'
import { ProgressBar } from '../ui/ProgressBar'
import { InstanceIcon } from './InstanceIcon'

export function InstanceCard({
  instance,
  selected,
  launching,
  progress,
  showLoader,
  size = 'small',
  dragging = false,
  fileHover = false,
  renaming = false,
  dropIndicator = false,
  onSelect,
  onPlay,
  onContextMenu,
  onDragStart,
  onDragEnd,
  onFileDragOver,
  onFileDragLeave,
  onFileDrop,
  onRenameSubmit,
  onRenameCancel,
}: {
  instance: Instance
  selected: boolean
  launching: boolean
  progress: number
  showLoader: boolean
  size?: CardSize
  dragging?: boolean
  fileHover?: boolean
  renaming?: boolean
  dropIndicator?: boolean
  onSelect: () => void
  onPlay: () => void
  onContextMenu: (event: MouseEvent<HTMLElement>) => void
  onDragStart?: () => void
  onDragEnd?: () => void
  onFileDragOver?: () => void
  onFileDragLeave?: () => void
  onFileDrop?: (files: FileList) => void
  onRenameSubmit?: (name: string) => void
  onRenameCancel?: () => void
}) {
  const { t } = useI18n()
  const style = CARD_SIZE_STYLES[size]
  const squareIcons = useSettingsStore((state) => state.settings.squareIcons)
  const [draftName, setDraftName] = useState(instance.name)
  const renameCancelled = useRef(false)

  const handleDragStart = (event: DragEvent<HTMLElement>): void => {
    event.dataTransfer.setData('text/plain', instance.id)
    event.dataTransfer.effectAllowed = 'move'
    onDragStart?.()
  }

  const hasFiles = (event: DragEvent<HTMLElement>): boolean =>
    Array.from(event.dataTransfer.types).includes('Files')

  useEffect(() => {
    if (!renaming) return
    setDraftName(instance.name)
    renameCancelled.current = false
  }, [renaming, instance.name])

  const commitRename = (): void => {
    if (renameCancelled.current) return
    const next = draftName.trim()
    if (!next || next === instance.name) {
      onRenameCancel?.()
      return
    }
    onRenameSubmit?.(next)
  }

  return (
    <article
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      data-instance-id={instance.id}
      data-drop-target={dropIndicator || undefined}
      draggable={!renaming}
      onClick={() => {
        if (!renaming) onSelect()
      }}
      onDoubleClick={() => {
        if (!renaming) onPlay()
      }}
      onContextMenu={onContextMenu}
      onDragStart={handleDragStart}
      onDragEnd={() => onDragEnd?.()}
      onDragOver={(event) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        event.stopPropagation()
        onFileDragOver?.()
      }}
      onDragLeave={(event) => {
        if (!hasFiles(event)) return
        const next = event.relatedTarget as Node | null
        if (!next || !event.currentTarget.contains(next)) onFileDragLeave?.()
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        event.stopPropagation()
        onFileDrop?.(event.dataTransfer.files)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect()
        }
      }}
      className={cn(
        'focus-ring group relative flex w-full cursor-grab select-none flex-col text-left active:cursor-grabbing',
        style.cardGap,
        dragging && 'opacity-40',
      )}
    >
      <div className="relative">
        <div
          style={{ height: Math.round(style.icon * 0.76) }}
          className={cn(
            'relative flex w-full items-center justify-center overflow-hidden transition-colors',
            squareIcons ? 'rounded-none' : 'rounded-lg',
            dropIndicator && 'bg-control/10 ring-2 ring-control/70',
            fileHover && 'bg-control/10 ring-1 ring-control/50',
          )}
        >
          <InstanceIcon size={style.icon} iconKey={instance.iconKey} />

          {instance.running && (
            <span className="absolute bottom-1 left-1 h-1.5 w-1.5 rounded-full bg-success" />
          )}
        </div>

        {launching && (
          <ProgressBar
            value={progress}
            className="absolute inset-x-0 -bottom-[6px] h-0.5 rounded-none"
          />
        )}
      </div>

      <div
        className={cn(
          'flex w-full flex-col justify-center rounded border text-center transition-colors',
          style.cardPadding,
          selected
            ? 'border-control bg-elevated'
            : 'border-border bg-card group-hover:border-muted/50',
        )}
      >
        {renaming ? (
          <input
            autoFocus
            value={draftName}
            maxLength={INSTANCE_NAME_MAX_LENGTH}
            draggable={false}
            aria-label={t('context.rename')}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.stopPropagation()}
            onChange={(event) => setDraftName(event.target.value)}
            onBlur={commitRename}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === 'Enter') {
                event.preventDefault()
                event.currentTarget.blur()
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                renameCancelled.current = true
                onRenameCancel?.()
              }
            }}
            className="h-6 w-full shrink-0 rounded border border-control/70 bg-bg px-1 text-center text-[11px] font-medium text-fg outline-none"
          />
        ) : (
          <h3
            className={cn(
              'w-full shrink-0 break-words text-center font-medium text-fg/90 [overflow-wrap:anywhere]',
              style.title,
            )}
            title={instance.name}
          >
            {instance.name}
          </h3>
        )}

        {showLoader && (
          <p
            className={cn(
              'mt-0.5 w-full shrink-0 truncate text-center font-medium leading-none text-muted',
              style.loader,
            )}
          >
            {t(LOADER_LABELS[instance.loader])}
          </p>
        )}
      </div>
    </article>
  )
}
