import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { useI18n } from '../../i18n'
import { describeError } from '../../lib/errors'
import { useInstancesStore } from '../../store/instances'
import { useLaunchStore } from '../../store/launch'
import { notify } from '../../store/notifications'
import { useUiStore } from '../../store/ui'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'

export function DeleteInstanceModal() {
  const { t } = useI18n()
  const id = useUiStore((state) => state.deleteInstanceId)
  const close = useUiStore((state) => state.closeDelete)
  const instances = useInstancesStore((state) => state.instances)
  const removeInstance = useInstancesStore((state) => state.removeInstance)
  const runningId = useLaunchStore((state) => state.runningId)
  const installingIds = useLaunchStore((state) => state.installingIds)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Ошибка от предыдущей попытки не должна оставаться при открытии окна
  // для другой версии или после его закрытия.
  useEffect(() => {
    setError(null)
    setBusy(false)
  }, [id])

  const instance = instances.find((item) => item.id === id) ?? null
  const instanceBusy =
    Boolean(instance) &&
    (runningId === instance?.id ||
      instance?.running === true ||
      installingIds.includes(instance?.id ?? ''))

  const confirm = async (): Promise<void> => {
    if (!instance) return

    setBusy(true)
    setError(null)
    try {
      const removed = await removeInstance(instance.id)
      if (removed) {
        notify.success(t('delete.successTitle'), t('delete.successDesc', { name: removed.name }))
      }
      close()
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={Boolean(instance)}
      title={t('delete.title')}
      description={instance ? t('delete.desc', { name: instance.name }) : undefined}
      onClose={close}
      busy={busy}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" onClick={() => void confirm()} disabled={busy || instanceBusy}>
            <Trash2 size={13} />
            {busy ? t('common.loading') : t('delete.confirm')}
          </Button>
        </>
      }
    >
      <div className="rounded border border-danger/25 bg-danger/5 px-3 py-2 text-[11px] leading-relaxed text-muted">
        {instance?.name}
      </div>
      {instanceBusy && (
        <p className="mt-2 rounded border border-warning/30 bg-warning/10 px-2 py-1.5 text-[11px] text-warning">
          {t('delete.stopFirst')}
        </p>
      )}
      {error && (
        <p className="mt-2 rounded border border-danger/30 bg-danger/10 px-2 py-1.5 text-[11px] text-danger">
          {error}
        </p>
      )}
    </Modal>
  )
}
