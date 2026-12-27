import { AlertTriangle, CheckCircle2, Clock3, Loader2, X } from 'lucide-react'
import { useI18n } from '../../i18n'
import { describeError } from '../../lib/errors'
import { LOADER_LABELS } from '../../lib/loaders'
import { cn } from '../../lib/utils'
import { useBuildProgressStore, type BuildJob } from '../../store/buildProgress'
import { useInstancesStore } from '../../store/instances'
import { notify } from '../../store/notifications'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { ProgressBar } from '../ui/ProgressBar'
import { PauseGlyph, PlayGlyph } from './DownloadGlyphs'
import { InstanceIcon } from './InstanceIcon'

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
      onClose={dismiss}
      width="max-w-lg"
      footer={
        <Button variant="secondary" onClick={dismiss}>
          <X size={12} />
          {t('builds.progressHide')}
        </Button>
      }
    >
      <div className="max-h-[64vh] space-y-1 overflow-y-auto pr-1">
        {jobs.map((job) => (
          <BuildJobRow key={job.taskId} job={job} />
        ))}
      </div>
    </Modal>
  )
}

function BuildJobRow({ job }: { job: BuildJob }) {
  const { t } = useI18n()
  const pause = useBuildProgressStore((state) => state.pause)
  const resume = useBuildProgressStore((state) => state.resume)
  const cancel = useBuildProgressStore((state) => state.cancel)
  const iconKey = useInstancesStore(
    (state) => state.instances.find((instance) => instance.id === job.instanceId)?.iconKey,
  )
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
        'rounded border px-2 py-1.5 transition-colors',
        failed
          ? 'border-danger/35 bg-danger/10'
          : done
            ? 'border-success/35 bg-success/[0.07]'
            : active
              ? 'border-control/50 bg-control/[0.07]'
              : 'border-border bg-card',
      )}
    >
      <div className="flex items-center gap-2">
        <InstanceIcon iconKey={iconKey} size={22} className="self-center" />

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-1.5">
            <p
              className="min-w-0 truncate text-[11px] font-semibold leading-tight text-fg"
              title={job.instanceName}
            >
              {job.instanceName}
            </p>
            <p className="shrink-0 text-[9px] leading-tight text-muted">
              Minecraft {job.mcVersion} · {t(LOADER_LABELS[job.loader])}
            </p>
          </div>
          {(job.buildName || active) && (
            <div className="mt-0.5 flex min-w-0 items-baseline gap-1.5 text-[9px] leading-tight">
              {job.buildName && (
                <span
                  className="min-w-0 max-w-[55%] shrink truncate text-subtle"
                  title={t('builds.progressBuild', { name: job.buildName })}
                >
                  {t('builds.progressBuild', { name: job.buildName })}
                </span>
              )}
              {active && (
                <span className="min-w-0 flex-1 truncate text-muted" title={job.detail}>
                  {stageLabel}
                  {job.detail ? ` · ${job.detail}` : ''}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1 text-[10px] font-medium">
          {job.status === 'queued' && (
            <>
              {job.paused ? (
                <PauseGlyph className="text-control" />
              ) : (
                <Clock3 size={11} className="text-subtle" />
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
                <Loader2 size={11} className="animate-spin text-control" />
              )}
              <span className="tabular-nums text-fg">{percent}%</span>
            </>
          )}
          {done && (
            <>
              <CheckCircle2 size={12} className="text-success" />
              <span className="text-success">{t('builds.progressDone')}</span>
            </>
          )}
          {failed && (
            <>
              <AlertTriangle size={12} className="text-danger" />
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
        <ProgressBar
          value={job.percent}
          className={cn('mt-1 h-1', job.paused && 'opacity-70')}
          barClassName="transition-[width] duration-150 ease-out"
        />
      )}

      {failed && job.error && (
        <p className="mt-1 text-[10px] leading-relaxed text-danger">{job.error}</p>
      )}
    </div>
  )
}
