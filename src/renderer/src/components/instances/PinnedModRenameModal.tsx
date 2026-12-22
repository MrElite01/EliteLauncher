import { useEffect, useState, type FormEvent } from 'react'
import type { ModrinthSearchHit } from '@shared/types/modrinth'
import { useI18n } from '../../i18n'
import { describeError } from '../../lib/errors'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { TextInput } from '../ui/TextInput'

export function PinnedModRenameModal({
  mod,
  onClose,
  onSubmit,
}: {
  mod: ModrinthSearchHit | null
  onClose: () => void
  onSubmit: (projectId: string, title: string) => Promise<void>
}) {
  const { t } = useI18n()
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!mod) return
    setName(mod.title)
    setSaving(false)
    setError(null)
  }, [mod])

  if (!mod) return null

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const title = name.trim()
    if (!title) {
      setError(t('mods.renameEmpty'))
      return
    }

    setSaving(true)
    setError(null)
    try {
      await onSubmit(mod.projectId, title)
      onClose()
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      title={t('mods.renameTitle')}
      description={t('mods.renameDesc')}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" form="rename-pinned-mod" disabled={saving}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form id="rename-pinned-mod" onSubmit={(event) => void submit(event)} className="space-y-1">
        <label className="block space-y-1">
          <span className="block text-[10px] font-semibold uppercase tracking-wide text-subtle">
            {t('mods.nameLabel')}
          </span>
          <TextInput
            autoFocus
            value={name}
            maxLength={200}
            onChange={(event) => setName(event.target.value)}
            placeholder={t('mods.nameLabel')}
          />
        </label>
        {error && (
          <p className="rounded border border-danger/30 bg-danger/10 px-2.5 py-2 text-[11px] text-danger">
            {error}
          </p>
        )}
      </form>
    </Modal>
  )
}
