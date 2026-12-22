import { useState, type DragEvent } from 'react'
import { Folder, FolderPlus, GripVertical, Inbox, Trash2 } from 'lucide-react'
import { useI18n } from '../../i18n'
import { describeError } from '../../lib/errors'
import { formatInstancesCount } from '../../lib/format'
import {
  buildGroupEntries,
  nextGroupOrder,
  normalizeGroupEntries,
  reorderGroupEntries,
  type GroupDropPosition,
} from '../../lib/groupOrder'
import { useInstancesStore } from '../../store/instances'
import { notify } from '../../store/notifications'
import { useSettingsStore } from '../../store/settings'
import { useUiStore } from '../../store/ui'
import { Button, IconButton } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { TextInput } from '../ui/TextInput'

export function GroupManagerModal() {
  const { t, language } = useI18n()
  const open = useUiStore((state) => state.groupsOpen)
  const close = useUiStore((state) => state.closeGroups)
  const settings = useSettingsStore((state) => state.settings)
  const update = useSettingsStore((state) => state.update)
  const instances = useInstancesStore((state) => state.instances)
  const moveToGroup = useInstancesStore((state) => state.moveToGroup)

  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [draggingKey, setDraggingKey] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState<{
    key: string
    position: GroupDropPosition
  } | null>(null)

  const entries = buildGroupEntries(settings.groups, settings.ungroupedOrder, t('groups.ungrouped'))
  const customGroups = [...settings.groups].sort((a, b) => a.order - b.order)
  const knownGroupIds = new Set(settings.groups.map((group) => group.id))

  const create = async (): Promise<void> => {
    const name = draft.trim()
    if (!name) {
      setError(t('groups.nameError'))
      return
    }
    if (customGroups.some((group) => group.name.toLowerCase() === name.toLowerCase())) {
      setError(t('groups.existsError'))
      return
    }

    setCreating(true)
    setError(null)
    try {
      const group = {
        id: `group-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        order: nextGroupOrder(settings.groups, settings.ungroupedOrder),
      }
      const nextEntries = buildGroupEntries(
        [...settings.groups, group],
        settings.ungroupedOrder,
        t('groups.ungrouped'),
      )
      const normalized = normalizeGroupEntries(nextEntries)
      await update({
        groups: normalized.groups,
        ungroupedOrder: normalized.ungroupedOrder,
      })
      setDraft('')
      notify.success(t('groups.createdTitle'), t('groups.createdDesc', { name: group.name }))
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setCreating(false)
    }
  }

  const remove = async (groupId: string, groupName: string): Promise<void> => {
    setBusyId(groupId)
    try {
      const affected = instances.filter((instance) => instance.groupId === groupId)
      await Promise.all(affected.map((instance) => moveToGroup(instance.id, '')))
      const nextEntries = buildGroupEntries(
        settings.groups.filter((group) => group.id !== groupId),
        settings.ungroupedOrder,
        t('groups.ungrouped'),
      )
      const normalized = normalizeGroupEntries(nextEntries)
      await update({
        groups: normalized.groups,
        ungroupedOrder: normalized.ungroupedOrder,
      })
      setDeleteId(null)
      notify.success(t('groups.deletedTitle'), t('groups.deletedDesc', { name: groupName }))
    } catch (cause) {
      notify.error(t('common.error'), describeError(cause, t))
    } finally {
      setBusyId(null)
    }
  }

  const reorder = async (
    draggedKey: string,
    targetKey: string,
    position: GroupDropPosition,
  ): Promise<void> => {
    if (draggedKey === targetKey) return
    const result = reorderGroupEntries(entries, draggedKey, targetKey, position)
    if (!result) return
    try {
      await update({ groups: result.groups, ungroupedOrder: result.ungroupedOrder })
    } catch (cause) {
      notify.error(t('common.error'), describeError(cause, t))
    }
  }

  const handleDragStart = (event: DragEvent<HTMLElement>, key: string): void => {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', key)
    setDraggingKey(key)
  }

  const handleDragOver = (event: DragEvent<HTMLElement>, key: string): void => {
    if (draggingKey === null) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const rect = event.currentTarget.getBoundingClientRect()
    const position: GroupDropPosition =
      event.clientY > rect.top + rect.height / 2 ? 'after' : 'before'
    setDragOver({ key, position })
  }

  const handleDragLeave = (event: DragEvent<HTMLElement>, key: string): void => {
    const next = event.relatedTarget as Node | null
    if (!next || !event.currentTarget.contains(next)) {
      setDragOver((current) => (current?.key === key ? null : current))
    }
  }

  const handleDrop = (event: DragEvent<HTMLElement>, targetKey: string): void => {
    event.preventDefault()
    if (draggingKey !== null) {
      const rect = event.currentTarget.getBoundingClientRect()
      const position: GroupDropPosition =
        event.clientY > rect.top + rect.height / 2 ? 'after' : 'before'
      void reorder(draggingKey, targetKey, position)
    }
    setDraggingKey(null)
    setDragOver(null)
  }

  const moveToEnd = (): void => {
    if (draggingKey === null) return
    const last = entries.at(-1)
    if (last && last.key !== draggingKey) {
      void reorder(draggingKey, last.key, 'after')
    }
    setDraggingKey(null)
    setDragOver(null)
  }

  return (
    <Modal
      open={open}
      title={t('groups.title')}
      description={t('groups.desc')}
      onClose={close}
      width="max-w-md"
      footer={
        <Button variant="secondary" onClick={close}>
          {t('common.close')}
        </Button>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-1.5">
          <TextInput
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value)
              setError(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void create()
              }
            }}
            placeholder={t('groups.namePlaceholder')}
            disabled={creating}
            className="min-w-0 flex-1"
          />
          <Button variant="primary" size="md" onClick={() => void create()} disabled={creating}>
            <FolderPlus size={13} />
            {t('groups.create')}
          </Button>
        </div>

        {error && (
          <p className="rounded border border-danger/30 bg-danger/10 px-2 py-1.5 text-[11px] text-danger">
            {error}
          </p>
        )}

        <div className="space-y-1.5">
          {customGroups.length === 0 && (
            <p className="rounded border border-dashed border-border px-3 py-3 text-[11px] leading-relaxed text-subtle">
              {t('groups.empty')}
            </p>
          )}

          {entries.map((entry) => {
            const count = instances.filter((instance) =>
              entry.ungrouped
                ? !instance.groupId || !knownGroupIds.has(instance.groupId)
                : instance.groupId === entry.key,
            ).length
            return (
              <div
                key={entry.key || 'ungrouped'}
                draggable
                onDragStart={(event) => handleDragStart(event, entry.key)}
                onDragEnd={() => {
                  setDraggingKey(null)
                  setDragOver(null)
                }}
                onDragOver={(event) => handleDragOver(event, entry.key)}
                onDragLeave={(event) => handleDragLeave(event, entry.key)}
                onDrop={(event) => handleDrop(event, entry.key)}
                className={[
                  'overflow-hidden rounded border bg-card transition-colors',
                  dragOver?.key === entry.key && draggingKey !== entry.key
                    ? dragOver.position === 'before'
                      ? 'border-control/60 border-t-2 border-t-control bg-control/[0.06]'
                      : 'border-control/60 border-b-2 border-b-control bg-control/[0.06]'
                    : 'border-border',
                  draggingKey === entry.key ? 'opacity-50' : '',
                ].join(' ')}
              >
                <div className="flex cursor-grab items-center gap-2 px-2.5 py-2 active:cursor-grabbing">
                  <GripVertical size={12} className="shrink-0 text-subtle" />
                  {entry.ungrouped ? (
                    <Inbox size={14} className="shrink-0 text-subtle" />
                  ) : (
                    <Folder size={14} className="shrink-0 text-accent-soft" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-fg">
                    {entry.name}
                  </span>
                  <span className="text-[10px] text-subtle">
                    {formatInstancesCount(count, language)}
                  </span>
                  {!entry.ungrouped && (
                    <IconButton
                      label={t('groups.delete')}
                      className="h-6 w-6"
                      onClick={() => setDeleteId(deleteId === entry.key ? null : entry.key)}
                      disabled={busyId === entry.key}
                    >
                      <Trash2 size={12} />
                    </IconButton>
                  )}
                </div>

                {!entry.ungrouped && deleteId === entry.key && (
                  <div className="space-y-2 border-t border-border/70 bg-danger/[0.04] px-2.5 py-2">
                    <p className="text-[10px] leading-relaxed text-muted">
                      {t('groups.deleteDesc')}
                    </p>
                    <div className="flex justify-end gap-1.5">
                      <Button size="sm" variant="ghost" onClick={() => setDeleteId(null)}>
                        {t('common.cancel')}
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={busyId === entry.key}
                        onClick={() => void remove(entry.key, entry.name)}
                      >
                        <Trash2 size={12} />
                        {t('common.delete')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}

          {draggingKey !== null && (
            <div
              onDragOver={(event) => {
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                setDragOver({ key: '__end__', position: 'after' })
              }}
              onDragLeave={(event) => {
                const next = event.relatedTarget as Node | null
                if (!next || !event.currentTarget.contains(next)) {
                  setDragOver((current) => (current?.key === '__end__' ? null : current))
                }
              }}
              onDrop={(event) => {
                event.preventDefault()
                moveToEnd()
              }}
              className={[
                'h-8 rounded border border-transparent transition-colors',
                dragOver?.key === '__end__' ? 'border-control/40 bg-control/[0.05]' : '',
              ].join(' ')}
              aria-label={t('groups.dropAtEnd')}
            />
          )}
        </div>

        <p className="text-[10px] leading-relaxed text-subtle">{t('groups.dragHint')}</p>
      </div>
    </Modal>
  )
}
