import { useRef, useState, type DragEvent } from 'react'
import { Folder, FolderPlus, GripVertical, Inbox, Trash2 } from 'lucide-react'
import { useI18n } from '../../i18n'
import { describeError } from '../../lib/errors'
import { formatInstancesCount } from '../../lib/format'
import { buildGroupEntries, nextGroupOrder, normalizeGroupEntries } from '../../lib/groupOrder'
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
  const lastSwapTargetRef = useRef<string | null>(null)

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

  /** Меняет две группы местами — направление и точка наведения не важны. */
  const swapGroups = async (draggedKey: string, targetKey: string): Promise<void> => {
    if (draggedKey === targetKey) return
    const current = useSettingsStore.getState().settings
    const currentEntries = buildGroupEntries(
      current.groups,
      current.ungroupedOrder,
      t('groups.ungrouped'),
    )
    const draggedIndex = currentEntries.findIndex((entry) => entry.key === draggedKey)
    const targetIndex = currentEntries.findIndex((entry) => entry.key === targetKey)
    if (draggedIndex < 0 || targetIndex < 0) return
    const next = [...currentEntries]
    const draggedEntry = next[draggedIndex]
    const targetEntry = next[targetIndex]
    if (!draggedEntry || !targetEntry) return
    next[draggedIndex] = targetEntry
    next[targetIndex] = draggedEntry
    const result = normalizeGroupEntries(next)
    try {
      await update({ groups: result.groups, ungroupedOrder: result.ungroupedOrder })
    } catch (cause) {
      notify.error(t('common.error'), describeError(cause, t))
    }
  }

  const handleDragStart = (event: DragEvent<HTMLElement>, key: string): void => {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', key)
    lastSwapTargetRef.current = null
    setDraggingKey(key)
  }

  const handleDragOver = (event: DragEvent<HTMLElement>, key: string): void => {
    if (draggingKey === null) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (key === draggingKey) {
      lastSwapTargetRef.current = null
      return
    }
    if (lastSwapTargetRef.current === key) return
    lastSwapTargetRef.current = key
    void swapGroups(draggingKey, key)
  }

  const handleDrop = (event: DragEvent<HTMLElement>): void => {
    event.preventDefault()
    setDraggingKey(null)
    lastSwapTargetRef.current = null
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
                  lastSwapTargetRef.current = null
                }}
                onDragOver={(event) => handleDragOver(event, entry.key)}
                onDrop={handleDrop}
                className={[
                  'overflow-hidden rounded border bg-card transition-colors',
                  'border-border',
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
        </div>

        <p className="text-[10px] leading-relaxed text-subtle">{t('groups.dragHint')}</p>
      </div>
    </Modal>
  )
}
