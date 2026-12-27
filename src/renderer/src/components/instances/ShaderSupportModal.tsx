import { AlertTriangle } from 'lucide-react'
import type { Instance } from '@shared/types/instance'
import { useI18n } from '../../i18n'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'

/** Окно-предупреждение: шейдеры не будут работать без OptiFine/Iris. */
export function ShaderSupportModal({
  instance,
  reason,
  onClose,
}: {
  instance: Instance | null
  reason?: string
  onClose: () => void
}) {
  const { t } = useI18n()
  if (!instance) return null

  // Технологию выбираем по тексту причины, если она там названа, и только
  // при её отсутствии — по загрузчику версии. Саму причину показываем всегда.
  const mentionsOptifine = Boolean(reason && /optifine/i.test(reason))
  const mentionsIris = Boolean(reason && /iris|oculus|fabric|quilt/i.test(reason))
  const usesOptifine = mentionsOptifine
    ? true
    : mentionsIris
      ? false
      : instance.loader === 'vanilla' || instance.loader === 'forge'
  const description = usesOptifine
    ? t('shader.supportMissingOptifineDesc', { version: instance.mcVersion })
    : t('shader.supportMissingIrisDesc', { version: instance.mcVersion })
  const hint = usesOptifine
    ? t('shader.supportMissingOptifineHint')
    : t('shader.supportMissingIrisHint')
  const detail = reason?.trim() || undefined

  return (
    <Modal
      open
      title={t('shader.supportMissingTitle')}
      description={`${instance.name} · Minecraft ${instance.mcVersion}`}
      onClose={onClose}
      width="max-w-md"
      footer={
        <Button variant="primary" onClick={onClose}>
          {t('common.close')}
        </Button>
      }
    >
      <div className="space-y-3">
        <div className="flex items-start gap-2.5 rounded border border-warning/35 bg-warning/[0.07] px-3 py-2.5 text-[11px] leading-relaxed text-warning">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" />
          <p>{description}</p>
        </div>
        {detail && <p className="text-[10px] leading-relaxed text-subtle">{detail}</p>}
        <p className="text-[10px] leading-relaxed text-muted">{hint}</p>
        {usesOptifine && (
          <p className="text-[10px] leading-relaxed text-muted">{t('shader.fabricIrisHint')}</p>
        )}
      </div>
    </Modal>
  )
}
