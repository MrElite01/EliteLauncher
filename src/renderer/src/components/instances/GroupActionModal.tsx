import { useEffect, useState } from 'react'
import { Save, Trash2 } from 'lucide-react'
import { useI18n } from '../../i18n'
import { describeError } from '../../lib/errors'
import { buildGroupEntries, normalizeGroupEntries } from '../../lib/groupOrder'
import { useInstancesStore } from '../../store/instances'
import { notify } from '../../store/notifications'
import { useSettingsStore } from '../../store/settings'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { TextInput } from '../ui/TextInput'

export interface GroupActionState {
  mode: 'rename' | 'delete'
  key: string
  name: string
  ungrouped: boolean
}

export function GroupActionModal({
  state,
  onClose,
}: {
  state: GroupActionState | null
  onClose: () => void
}) {
  const { t } = useI18n()
  const settings = useSettingsStore((store) => store.settings)
  const update = useSettingsStore((store) => store.update)
  const instances = useInstancesStore((store) => store.instances)
  const moveToGroup = useInstancesStore((store) => store.moveToGroup)

  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setDraft(state?.name ?? '')
    setError(null)
    setBusy(false)
  }, [state])

  if (!state) return null

  const rename = async (): Promise<void> => {
    // «Без группы» — служебная группа, переименование недоступно.
    if (state.ungrouped) return
    const name = draft.trim()
    if (!name) {
      setError(t('groups.nameError'))
      return
    }
    if (name.length > 40) {
      setError(t('groups.nameLengthError'))
      return
    }
    const duplicate = settings.groups.some(
      (group) => group.id !== state.key && group.name.toLowerCase() === name.toLowerCase(),
    )
    if (duplicate || name.toLowerCase() === t('groups.ungrouped').toLowerCase()) {
      setError(t('groups.existsError'))
      return
    }

    setBusy(true)
    setError(null)
    try {
      await update({
        groups: settings.groups.map((group) =>
          group.id === state.key ? { ...group, name } : group,
        ),
      })
      notify.success(t('groups.renamedTitle'), t('groups.renamedDesc', { old: state.name, name }))
      onClose()
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (): Promise<void> => {
    if (state.ungrouped) return
    setBusy(true)
    setError(null)
    try {
      const affected = instances.filter((instance) => instance.groupId === state.key)
      await Promise.all(affected.map((instance) => moveToGroup(instance.id, '')))
      const entries = buildGroupEntries(
        settings.groups.filter((group) => group.id !== state.key),
        settings.ungroupedOrder,
        t('groups.ungrouped'),
      )
      const normalized = normalizeGroupEntries(entries)
      await update({
        groups: normalized.groups,
        ungroupedOrder: normalized.ungroupedOrder,
      })
      notify.success(t('groups.deletedTitle'), t('groups.deletedDesc', { name: state.name }))
      onClose()
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setBusy(false)
    }
  }

  const renaming = state.mode === 'rename'

  return (
    <Modal
      open
      title={renaming ? t('groups.renameTitle') : t('groups.deleteTitle')}
      description={renaming ? t('groups.renameDesc') : t('groups.deleteDesc')}
      onClose={onClose}
      width="max-w-sm"
      busy={busy}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          {renaming ? (
            <Button variant="primary" onClick={() => void rename()} disabled={busy}>
              <Save size={13} />
              {t('common.save')}
            </Button>
          ) : (
            <Button variant="danger" onClick={() => void remove()} disabled={busy}>
              <Trash2 size={13} />
              {t('groups.deleteConfirm')}
            </Button>
          )}
        </>
      }
    >
      {renaming ? (
        <div className="space-y-3">
          <TextInput
            autoFocus
            value={draft}
            maxLength={40}
            onChange={(event) => {
              setDraft(event.target.value)
              setError(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void rename()
              }
            }}
            placeholder={t('groups.renamePlaceholder')}
          />
          {error && (
            <p className="rounded border border-danger/30 bg-danger/10 px-2 py-1.5 text-[11px] text-danger">
              {error}
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="rounded border border-danger/25 bg-danger/5 px-3 py-2 text-[11px] text-muted">
            {state.name}
          </div>
          <p className="text-[11px] leading-relaxed text-muted">{t('groups.deleteDesc')}</p>
          {error && (
            <p className="rounded border border-danger/30 bg-danger/10 px-2 py-1.5 text-[11px] text-danger">
              {error}
            </p>
          )}
        </div>
      )}
    </Modal>
  )
}
