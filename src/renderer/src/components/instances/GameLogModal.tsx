import { useEffect, useRef } from 'react'
import { Copy } from 'lucide-react'
import { useI18n } from '../../i18n'
import { notify } from '../../store/notifications'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'

/**
 * Всплывающее окно с логами запущенной версии. Открывается кнопкой в
 * тулбаре, а не блоком под кнопками панели управления.
 */
export function GameLogModal({
  open,
  instanceName,
  lines,
  onClose,
}: {
  open: boolean
  instanceName: string
  lines: string[]
  onClose: () => void
}) {
  const { t } = useI18n()
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (open) bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [open, lines.length])

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      notify.success(t('game.logsCopiedTitle'), t('game.logsCopiedDesc'))
    } catch {
      notify.error(t('common.error'), t('game.logsCopyFailed'))
    }
  }

  return (
    <Modal
      open={open}
      title={t('game.logsTitle', { name: instanceName })}
      description={t('game.logsDesc')}
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void copy()}
          disabled={lines.length === 0}
        >
          <Copy size={13} />
          {t('common.copy')}
        </Button>
      }
    >
      <div className="max-h-[60vh] overflow-y-auto rounded border border-border bg-bg/60">
        <pre className="whitespace-pre-wrap break-words p-3 font-mono text-[11px] leading-relaxed text-muted">
          {lines.length > 0 ? lines.join('\n') : t('game.logsEmpty')}
        </pre>
        <div ref={bottomRef} />
      </div>
    </Modal>
  )
}
