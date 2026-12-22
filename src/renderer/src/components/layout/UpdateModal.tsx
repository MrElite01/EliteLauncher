import { useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import { useI18n } from '../../i18n'
import { describeError } from '../../lib/errors'
import { useUpdaterStore } from '../../store/updater'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { ProgressBar } from '../ui/ProgressBar'

export function UpdateModal() {
  const { t } = useI18n()
  const state = useUpdaterStore((store) => store.state)
  const visible = useUpdaterStore((store) => store.visible)
  const dismiss = useUpdaterStore((store) => store.dismiss)
  const download = useUpdaterStore((store) => store.download)
  const install = useUpdaterStore((store) => store.install)
  const [error, setError] = useState<string | null>(null)

  if (!visible) return null

  const downloading = state.status === 'downloading'
  const downloaded = state.status === 'downloaded'
  const failed = state.status === 'error'
  const version = state.version ? ` ${state.version}` : ''

  const title = downloaded
    ? t('updater.downloadedTitle')
    : failed
      ? t('updater.errorTitle')
      : t('updater.availableTitle')

  const startDownload = async (): Promise<void> => {
    setError(null)
    try {
      await download()
    } catch (cause) {
      setError(describeError(cause, t))
    }
  }

  return (
    <Modal
      open
      title={title}
      description={failed ? undefined : t('updater.availableDesc', { version })}
      onClose={dismiss}
      busy={downloading}
      width="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={dismiss} disabled={downloading}>
            {t('updater.later')}
          </Button>
          {downloaded ? (
            <Button variant="primary" onClick={() => void install()}>
              <RefreshCw size={13} />
              {t('updater.restart')}
            </Button>
          ) : (
            !failed && (
              <Button variant="primary" onClick={() => void startDownload()} disabled={downloading}>
                <Download size={13} />
                {downloading ? t('updater.downloading') : t('updater.downloadAndInstall')}
              </Button>
            )
          )}
        </>
      }
    >
      <div className="space-y-3">
        {failed && (
          <p className="rounded border border-danger/30 bg-danger/10 px-2.5 py-2 text-[11px] leading-relaxed text-danger">
            {error || state.error || t('updater.errorDesc')}
          </p>
        )}

        {downloading && (
          <div className="space-y-1.5">
            <ProgressBar value={state.progress ?? 0} />
            <p className="text-center text-[10px] text-muted">
              {t('updater.downloadingProgress', { percent: Math.round(state.progress ?? 0) })}
            </p>
          </div>
        )}

        {downloaded && (
          <p className="rounded border border-success/30 bg-success/10 px-2.5 py-2 text-[11px] leading-relaxed text-success">
            {t('updater.downloadedDesc')}
          </p>
        )}

        {!failed && !downloading && !downloaded && state.releaseName && (
          <p className="rounded border border-border bg-bg/40 px-2.5 py-2 text-[11px] leading-relaxed text-muted">
            {state.releaseName}
          </p>
        )}

        {state.releaseNotes && !downloading && !downloaded && (
          <div className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded border border-border bg-bg/40 px-2.5 py-2 text-[10px] leading-relaxed text-subtle">
            {state.releaseNotes}
          </div>
        )}
      </div>
    </Modal>
  )
}
