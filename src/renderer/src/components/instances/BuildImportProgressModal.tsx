import { AlertTriangle, CheckCircle2, Clock3, Loader2, X } from 'lucide-react'
import { useI18n } from '../../i18n'
import { describeError } from '../../lib/errors'
import { LOADER_LABELS } from '../../lib/loaders'
import { cn } from '../../lib/utils'
import { useBuildProgressStore, type BuildJob } from '../../store/buildProgress'
import { notify } from '../../store/notifications'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { ProgressBar } from '../ui/ProgressBar'
import { PauseGlyph, PlayGlyph } from './DownloadGlyphs'

/** Одно окно прогресса для одной или сразу нескольких устанавливаемых сборок. */
export function BuildImportProgressModal() {
  const { t } = useI18n()
  const jobs = useBuildProgressStore((state) => state.jobs)
  const visible = useBuildProgressStore((state) => state.visible)
  const dismiss = useBuildProgressStore((state) => state.dismiss)

  if (!visible || jobs.length === 0) return null

  return (
    <Modal
      open
      title={t('builds.progressTitle')}
      description={t('builds.progressDesc', { count: jobs.length })}
      onClose={dismiss}
      width="max-w-lg"
      footer={
        <Button variant="secondary" onClick={dismiss}>
          <X size={12} />
          {t('builds.progressHide')}
        </Button>
      }
    >
      <div className="space-y-2.5">
        <div className="max-h-[52vh] space-y-2 overflow-y-auto pr-1">
          {jobs.map((job) => (
            <BuildJobRow key={job.taskId} job={job} />
          ))}
        </div>
        <p className="text-[10px] leading-relaxed text-subtle">{t('builds.progressHint')}</p>
      </div>
    </Modal>
  )
}

function BuildJobRow({ job }: { job: BuildJob }) {
  const { t } = useI18n()
  const pause = useBuildProgressStore((state) => state.pause)
  const resume = useBuildProgressStore((state) => state.resume)
  const cancel = useBuildProgressStore((state) => state.cancel)
  const percent = Math.min(100, Math.max(0, Math.round(job.percent)))
  const active = job.status === 'active'
  const pending = job.status === 'queued' || active
  const done = job.status === 'done'
  const failed = job.status === 'error'
  const stageLabel = job.paused
    ? t('panel.downloadPaused')
    : job.stage === 'preparing'
      ? t('builds.progressPreparing')
      : t('builds.progressInstalling')

  const togglePause = (): void => {
    const action = job.paused ? resume : pause
    void action(job.taskId).catch((error: unknown) => {
      notify.error(t('common.error'), describeError(error, t))
    })
  }

  const cancelJob = (): void => {
    void cancel(job.taskId).catch((error: unknown) => {
      notify.error(t('common.error'), describeError(error, t))
    })
  }

  return (
    <div
      data-build-progress={job.taskId}
      data-paused={job.paused ? 'true' : 'false'}
      className={cn(
        'rounded border px-3 py-2.5 transition-colors',
        failed
          ? 'border-danger/35 bg-danger/10'
          : done
            ? 'border-success/35 bg-success/[0.07]'
            : active
              ? 'border-control/50 bg-control/[0.07]'
              : 'border-border bg-card',
      )}
    >
      <div className="flex items-start gap-2.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[12px] font-semibold text-fg" title={job.instanceName}>
            {job.instanceName}
          </p>
          <p className="mt-0.5 truncate text-[10px] text-muted">
            Minecraft {job.mcVersion} · {t(LOADER_LABELS[job.loader])}
          </p>
          {job.buildName && (
            <p className="mt-0.5 truncate text-[9px] text-subtle" title={job.buildName}>
              {t('builds.progressBuild', { name: job.buildName })}
            </p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 pt-0.5 text-[10px] font-medium">
          {job.status === 'queued' && (
            <>
              {job.paused ? (
                <PauseGlyph className="text-control" />
              ) : (
                <Clock3 size={12} className="text-subtle" />
              )}
              <span className="text-subtle">
                {job.paused ? t('panel.downloadPaused') : t('builds.progressQueued')}
              </span>
            </>
          )}
          {active && (
            <>
              {job.paused ? (
                <PauseGlyph className="text-control" />
              ) : (
                <Loader2 size={12} className="animate-spin text-control" />
              )}
              <span className="tabular-nums text-fg">{percent}%</span>
            </>
          )}
          {done && (
            <>
              <CheckCircle2 size={13} className="text-success" />
              <span className="text-success">{t('builds.progressDone')}</span>
            </>
          )}
          {failed && (
            <>
              <AlertTriangle size={13} className="text-danger" />
              <span className="text-danger">{t('builds.progressFailed')}</span>
            </>
          )}
          {pending && (
            <>
              <button
                type="button"
                className={cn(
                  'focus-ring grid h-5 w-5 shrink-0 place-items-center rounded border transition-colors',
                  job.paused
                    ? 'border-control/50 bg-control/15 text-control hover:bg-control/20'
                    : 'border-border bg-fg/[0.03] text-muted hover:bg-fg/10 hover:text-fg',
                )}
                aria-label={job.paused ? t('panel.downloadResume') : t('panel.downloadPause')}
                title={job.paused ? t('panel.downloadResume') : t('panel.downloadPause')}
                onClick={togglePause}
              >
                {job.paused ? <PlayGlyph /> : <PauseGlyph />}
              </button>
              <button
                type="button"
                className="focus-ring grid h-5 w-5 shrink-0 place-items-center rounded border border-border bg-fg/[0.03] text-muted transition-colors hover:bg-danger/15 hover:text-danger"
                aria-label={t('panel.downloadCancel')}
                title={t('panel.downloadCancel')}
                onClick={cancelJob}
              >
                <X size={12} />
              </button>
            </>
          )}
        </div>
      </div>

      {active && (
        <div className="mt-2 space-y-1">
          <ProgressBar
            value={job.percent}
            className={cn('h-2', job.paused && 'opacity-70')}
            barClassName="transition-[width] duration-150 ease-out"
          />
          <div className="flex items-baseline justify-between gap-2 text-[10px]">
            <span className="min-w-0 truncate text-muted">{stageLabel}</span>
            {job.detail && (
              <span className="min-w-0 flex-1 truncate text-right text-subtle" title={job.detail}>
                {job.detail}
              </span>
            )}
          </div>
        </div>
      )}

      {failed && job.error && (
        <p className="mt-1.5 text-[10px] leading-relaxed text-danger">{job.error}</p>
      )}
    </div>
  )
}
