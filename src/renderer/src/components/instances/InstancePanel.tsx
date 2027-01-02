import {
  Archive,
  Copy,
  Download,
  FolderOpen,
  Info,
  LayoutGrid,
  Link2,
  Maximize2,
  Package,
  Play,
  ScrollText,
  Settings2,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Instance } from '@shared/types/instance'
import { useI18n, type TranslationKey } from '../../i18n'
import { downloadByteText } from '../../lib/downloadProgress'
import { describeError } from '../../lib/errors'
import { ipc } from '../../lib/ipc'
import { cn } from '../../lib/utils'
import { useBuildProgressStore, type BuildJob } from '../../store/buildProgress'
import { useInstancesStore } from '../../store/instances'
import { useLaunchStore, type LaunchStage } from '../../store/launch'
import { notify } from '../../store/notifications'
import { useResourceDownloadsStore, type ResourceDownload } from '../../store/resourceDownloads'
import { useSettingsStore } from '../../store/settings'
import { useUiStore } from '../../store/ui'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { ProgressBar } from '../ui/ProgressBar'
import { GameLogModal } from './GameLogModal'
import { PauseGlyph, PlayGlyph } from './DownloadGlyphs'
import { InstanceIcon } from './InstanceIcon'

const EMPTY_LOGS: string[] = []

const STAGE_KEYS: Record<LaunchStage, TranslationKey> = {
  'checking-java': 'game.stage.checkingJava',
  'downloading-java': 'game.stage.downloadingJava',
  'fetching-manifest': 'game.stage.fetchingManifest',
  'downloading-version': 'game.stage.downloadingVersion',
  'verifying-files': 'game.stage.verifyingFiles',
  'downloading-client': 'game.stage.downloadingClient',
  'downloading-libraries': 'game.stage.downloadingLibraries',
  'downloading-assets': 'game.stage.downloadingAssets',
  'extracting-natives': 'game.stage.extractingNatives',
  launching: 'game.stage.launching',
  'starting-game': 'game.stage.startingGame',
  running: 'game.stage.running',
  stopping: 'game.stage.stopping',
}

export function InstancePanel() {
  const { t } = useI18n()
  const instances = useInstancesStore((state) => state.instances)
  const selectedId = useInstancesStore((state) => state.selectedId)
  const runningId = useLaunchStore((state) => state.runningId)
  const installingIds = useLaunchStore((state) => state.installingIds)
  const progressMap = useLaunchStore((state) => state.progress)
  const stageMap = useLaunchStore((state) => state.stage)

  const instance = instances.find((item) => item.id === selectedId) ?? null

  return (
    <aside className="flex w-[168px] shrink-0 flex-col border-l border-border bg-surface">
      {instance ? (
        <PanelContent
          instance={instance}
          launching={runningId === instance.id && !instance.running}
          installing={installingIds.includes(instance.id)}
          running={instance.running}
          progress={progressMap[instance.id] ?? 0}
          stage={stageMap[instance.id] ?? 'checking-java'}
          t={t}
        />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-5 text-center">
          <LayoutGrid size={26} className="text-subtle" />
          <p className="text-xs font-medium text-muted">{t('instances.noSelection')}</p>
          <p className="text-[11px] leading-relaxed text-subtle">
            {t('instances.noSelectionDesc')}
          </p>
        </div>
      )}
    </aside>
  )
}

function PanelContent({
  instance,
  launching,
  installing,
  running,
  progress,
  stage,
  t,
}: {
  instance: Instance
  launching: boolean
  installing: boolean
  running: boolean
  progress: number
  stage: LaunchStage
  t: ReturnType<typeof useI18n>['t']
}) {
  const play = useLaunchStore((state) => state.play)
  const install = useLaunchStore((state) => state.install)
  const cancelInstall = useLaunchStore((state) => state.cancelInstall)
  const stop = useLaunchStore((state) => state.stop)
  const logs = useLaunchStore((state) => state.logs[instance.id] ?? EMPTY_LOGS)
  const showGameLogsButton = useSettingsStore((state) => state.settings.showGameLogsButton)
  const [logsOpen, setLogsOpen] = useState(false)
  const openInstanceSettings = useUiStore((state) => state.openInstanceSettings)
  const openCopy = useUiStore((state) => state.openCopy)
  const openDelete = useUiStore((state) => state.openDelete)
  const openDetails = useUiStore((state) => state.openDetails)
  const openShortcut = useUiStore((state) => state.openShortcut)
  const [exporting, setExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState<{ processed: number; total: number } | null>(
    null,
  )
  const smoothProgress = useSmoothedProgress(progress, launching || installing)
  const downloadItems = useResourceDownloadsStore((state) => state.items)
  const buildJobs = useBuildProgressStore((state) => state.jobs)
  // В «Фоновых загрузках» показываем и ресурсы из библиотеки, и сборки:
  // сборка остаётся здесь, даже если её окно прогресса уже закрыли.
  const activeDownloads = useMemo<BackgroundDownload[]>(() => {
    const resources: BackgroundDownload[] = Object.values(downloadItems)
      .filter((item) => item.instanceId === instance.id)
      .map((download) => ({
        kind: 'resource',
        key: `resource:${download.key}`,
        updatedAt: download.updatedAt,
        download,
      }))
    const builds: BackgroundDownload[] = buildJobs
      .filter(
        (job) =>
          job.instanceId === instance.id && (job.status === 'queued' || job.status === 'active'),
      )
      .map((job, index) => ({
        kind: 'build',
        key: `build:${job.taskId}`,
        // Задачи без прогресса сохраняют порядок очереди.
        updatedAt: job.updatedAt + index * 0.001,
        job,
      }))
    return [...resources, ...builds].sort((a, b) => a.updatedAt - b.updatedAt)
  }, [downloadItems, buildJobs, instance.id])

  useEffect(() => {
    return ipc.instances.onExportProgress((progress) => {
      if (progress.instanceId !== instance.id) return
      if (progress.done) {
        setExportProgress(null)
        return
      }
      setExportProgress({ processed: progress.processed, total: progress.total })
    })
  }, [instance.id])

  const openFolder = async (): Promise<void> => {
    try {
      await ipc.instances.openFolder(instance.id)
    } catch (error) {
      notify.error(t('panel.openFolderError'), describeError(error, t))
    }
  }

  const exportArchive = async (): Promise<void> => {
    setExporting(true)
    setExportProgress({ processed: 0, total: 0 })
    try {
      const destination = await ipc.instances.exportArchive(instance.id)
      if (destination) {
        notify.success(t('panel.exportDoneTitle'), t('panel.exportDoneDesc'))
      }
    } catch (error) {
      notify.error(t('panel.exportError'), describeError(error, t))
    } finally {
      setExporting(false)
      setExportProgress(null)
    }
  }

  const active = launching || running
  const needsInstall = instance.imported !== true && !instance.installed && !active && !installing

  const primaryLabel = installing
    ? t('panel.cancelInstall')
    : active
      ? t('panel.stop')
      : needsInstall
        ? t('panel.install')
        : t('panel.play')

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative flex flex-col items-center border-b border-border px-3 pb-2.5 pt-3 text-center">
        {showGameLogsButton && logs.length > 0 && (
          <Button
            variant="ghost"
            size="icon"
            className="absolute right-1.5 top-1.5 h-7 w-7 shrink-0"
            title={t('game.logsButton', { count: logs.length })}
            aria-label={t('game.logsButton', { count: logs.length })}
            onClick={() => setLogsOpen(true)}
          >
            <ScrollText size={13} />
          </Button>
        )}
        <InstanceIcon size={72} iconKey={instance.iconKey} />
        <h2
          className="mt-2 line-clamp-2 w-full break-words text-sm font-semibold leading-snug text-fg [overflow-wrap:anywhere]"
          title={instance.name}
        >
          {instance.name}
        </h2>
      </div>

      <div className="space-y-1.5 border-b border-border px-3 pb-3 pt-2.5">
        <Button
          size="lg"
          variant={active ? 'danger' : 'primary'}
          className="w-full"
          onClick={() => {
            if (installing) cancelInstall(instance.id)
            else if (active) stop(instance.id)
            else if (needsInstall) install(instance.id)
            else play(instance.id)
          }}
        >
          {installing ? (
            <X size={13} />
          ) : active ? (
            <Square size={12} />
          ) : needsInstall ? (
            <Package size={13} />
          ) : (
            <Play size={13} />
          )}
          {primaryLabel}
        </Button>

        {(launching || installing) && (
          <div className="space-y-1 pt-1">
            <ProgressBar value={smoothProgress} />
            <p className="text-center text-[10px] text-muted">
              {installing && stage === 'stopping'
                ? t('panel.cancellingInstall')
                : t(STAGE_KEYS[stage])}
              {stage !== 'stopping' ? ` · ${Math.round(smoothProgress)}%` : ''}
            </p>
          </div>
        )}

        {running && !launching && (
          <p className="pt-1 text-center text-[10px] font-medium text-success">
            {t('game.stage.running')}
          </p>
        )}

        {(exporting || exportProgress !== null) && (
          <div className="space-y-1 pt-1">
            <ProgressBar
              value={
                exportProgress && exportProgress.total > 0
                  ? (exportProgress.processed / exportProgress.total) * 100
                  : 0
              }
            />
            <p className="text-center text-[10px] text-muted">
              {exportProgress && exportProgress.total > 0
                ? t('panel.exportingProgress', {
                    processed: exportProgress.processed,
                    total: exportProgress.total,
                  })
                : t('panel.exporting')}
            </p>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        <div className="space-y-1.5">
          <Button
            size="sm"
            variant="secondary"
            className="h-8 w-full justify-start gap-2 whitespace-nowrap px-2.5 text-[11px]"
            onClick={() => openInstanceSettings(instance.id)}
          >
            <Settings2 size={12} />
            {t('panel.settings')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-8 w-full justify-start gap-2 whitespace-nowrap px-2.5 text-[11px]"
            onClick={() => void openFolder()}
          >
            <FolderOpen size={12} />
            {t('panel.openFolder')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-8 w-full justify-start gap-2 whitespace-nowrap px-2.5 text-[11px]"
            disabled={exporting}
            onClick={() => void exportArchive()}
          >
            <Archive size={12} />
            {exporting ? t('panel.exporting') : t('panel.export')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-8 w-full justify-start gap-2 whitespace-nowrap px-2.5 text-[11px]"
            onClick={() => openCopy(instance.id)}
          >
            <Copy size={12} />
            {t('panel.copy')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-8 w-full justify-start gap-2 whitespace-nowrap px-2.5 text-[11px]"
            onClick={() => openDetails(instance.id)}
          >
            <Info size={12} />
            {t('panel.details')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-8 w-full justify-start gap-2 whitespace-nowrap px-2.5 text-[11px]"
            onClick={() => openShortcut(instance.id)}
          >
            <Link2 size={12} />
            {t('panel.shortcut')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-8 w-full justify-start gap-2 whitespace-nowrap px-2.5 text-[11px]"
            onClick={() => openDelete(instance.id)}
          >
            <Trash2 size={12} />
            {t('panel.delete')}
          </Button>
        </div>

        {activeDownloads.length > 0 && <BackgroundDownloads downloads={activeDownloads} />}
      </div>
      <GameLogModal
        open={logsOpen}
        instanceName={instance.name}
        lines={logs}
        onClose={() => setLogsOpen(false)}
      />
    </div>
  )
}

type BackgroundDownload =
  | { kind: 'resource'; key: string; updatedAt: number; download: ResourceDownload }
  | { kind: 'build'; key: string; updatedAt: number; job: BuildJob }

/** Значок версии, в которую устанавливается загрузка или сборка. */
function useTargetIconKey(instanceId: string): string | undefined {
  return useInstancesStore(
    (state) => state.instances.find((instance) => instance.id === instanceId)?.iconKey,
  )
}

function BackgroundDownloads({ downloads }: { downloads: BackgroundDownload[] }) {
  const { t } = useI18n()
  const pause = useResourceDownloadsStore((state) => state.pause)
  const resume = useResourceDownloadsStore((state) => state.resume)
  const remove = useResourceDownloadsStore((state) => state.remove)
  const pauseBuild = useBuildProgressStore((state) => state.pause)
  const resumeBuild = useBuildProgressStore((state) => state.resume)
  const cancelBuild = useBuildProgressStore((state) => state.cancel)
  const [open, setOpen] = useState(false)

  const primary = downloads.at(-1)
  if (!primary) return null

  const reportError = (error: unknown): void => {
    notify.error(t('common.error'), describeError(error, t))
  }

  const togglePause = (download: ResourceDownload): void => {
    const action = download.paused ? resume : pause
    void action(download.key).catch(reportError)
  }

  const cancel = (download: ResourceDownload): void => {
    void remove(download.key).catch(reportError)
  }

  const toggleBuildPause = (job: BuildJob): void => {
    const action = job.paused ? resumeBuild : pauseBuild
    void action(job.taskId).catch(reportError)
  }

  const cancelBuildJob = (job: BuildJob): void => {
    void cancelBuild(job.taskId).catch(reportError)
  }

  const cancelAll = (): void => {
    const actions: Array<Promise<void>> = []
    for (const item of downloads) {
      if (item.kind === 'resource') actions.push(remove(item.download.key))
      else actions.push(cancelBuild(item.job.taskId))
    }
    void Promise.allSettled(actions).then((results) => {
      const failed = results.find((result) => result.status === 'rejected')
      if (failed && failed.status === 'rejected') reportError(failed.reason)
    })
  }

  return (
    <>
      <div className="space-y-1.5 rounded border border-border bg-bg/30 p-2">
        <button
          type="button"
          className="focus-ring flex w-full items-center gap-1.5 rounded px-0.5 py-0.5 text-left text-[10px] font-semibold uppercase tracking-wide text-muted transition-colors hover:bg-fg/[0.05] hover:text-fg"
          onClick={() => setOpen(true)}
          aria-label={t('panel.downloadsOpen')}
          title={t('panel.downloadsOpen')}
        >
          <Download size={11} className="shrink-0 text-accent-soft" />
          <span className="min-w-0 flex-1 truncate">{t('panel.backgroundDownloads')}</span>
          <span className="shrink-0 rounded bg-fg/[0.08] px-1 py-px text-[9px] font-semibold text-muted">
            {downloads.length}
          </span>
          <Maximize2 size={11} className="shrink-0 text-subtle" />
        </button>

        {primary.kind === 'resource' ? (
          <DownloadRow
            download={primary.download}
            onToggle={togglePause}
            onRemove={cancelAll}
            removeLabel={t('panel.downloadCancelAll')}
          />
        ) : (
          <BuildDownloadRow
            job={primary.job}
            onToggle={toggleBuildPause}
            onCancel={cancelAll}
            cancelLabel={t('panel.downloadCancelAll')}
          />
        )}
      </div>

      {/* Полный список открывается отдельным окном: загрузок может быть много,
          и раскрывающийся список в узкой панели для них не помещается.
          У каждой загрузки здесь свои пауза и отмена. */}
      <Modal
        open={open}
        title={t('panel.backgroundDownloads')}
        description={`${downloads.length} · ${t('panel.downloadsHint')}`}
        onClose={() => setOpen(false)}
        width="max-w-lg"
      >
        <div className="max-h-[64vh] space-y-1.5 overflow-y-auto pr-1">
          {downloads.map((item) =>
            item.kind === 'resource' ? (
              <DownloadRow
                key={item.key}
                download={item.download}
                onToggle={togglePause}
                onRemove={cancel}
              />
            ) : (
              <BuildDownloadRow
                key={item.key}
                job={item.job}
                onToggle={toggleBuildPause}
                onCancel={cancelBuildJob}
              />
            ),
          )}
        </div>
      </Modal>
    </>
  )
}

/** Строка сборки в фоновых загрузках: прогресс, пауза/продолжение и отмена. */
function BuildDownloadRow({
  job,
  onToggle,
  onCancel,
  cancelLabel,
}: {
  job: BuildJob
  /** Кнопка паузы/продолжения; без неё кнопка не показывается. */
  onToggle?: (job: BuildJob) => void
  /** Кнопка отмены; без неё кнопка не показывается. */
  onCancel?: (job: BuildJob) => void
  cancelLabel?: string
}) {
  const { t } = useI18n()
  const iconKey = useTargetIconKey(job.instanceId)
  const stageLabel = job.paused
    ? t('panel.downloadPaused')
    : job.status === 'queued'
      ? t('builds.progressQueued')
      : job.stage === 'preparing'
        ? t('builds.progressPreparing')
        : t('builds.progressInstalling')
  const detail = [stageLabel, job.detail].filter(Boolean).join(' · ')
  const title = job.buildName ?? t('builds.progressTitle')
  const removeLabel = cancelLabel ?? t('panel.downloadCancel')

  return (
    <div
      className="flex items-center gap-2"
      data-build-download={job.taskId}
      data-paused={job.paused ? 'true' : 'false'}
    >
      <InstanceIcon iconKey={iconKey} size={20} className="self-center" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-1.5">
          <span
            className="min-w-0 flex-1 truncate text-[10px] text-fg"
            title={`${job.instanceName} · ${title} · ${detail}`}
          >
            {title}
          </span>
          <span className="shrink-0 text-[10px] text-subtle">{Math.round(job.percent)}%</span>
          {onToggle && (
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
              onClick={() => onToggle(job)}
            >
              {job.paused ? <PlayGlyph /> : <PauseGlyph />}
            </button>
          )}
          {onCancel && (
            <button
              type="button"
              className="focus-ring grid h-5 w-5 shrink-0 place-items-center rounded border border-border bg-fg/[0.03] text-muted transition-colors hover:bg-danger/15 hover:text-danger"
              aria-label={removeLabel}
              title={removeLabel}
              onClick={() => onCancel(job)}
            >
              <X size={12} />
            </button>
          )}
        </div>
        <ProgressBar value={job.percent} className="h-1" />
      </div>
    </div>
  )
}

function DownloadRow({
  download,
  onToggle,
  onRemove,
  removeLabel,
}: {
  download: ResourceDownload
  /** Кнопка паузы/продолжения (показывается в свёрнутой панели). */
  onToggle?: (download: ResourceDownload) => void
  /** Кнопка отмены; без неё кнопка не показывается. */
  onRemove?: (download: ResourceDownload) => void
  removeLabel?: string
}) {
  const { t, language } = useI18n()
  const iconKey = useTargetIconKey(download.instanceId)
  const bytes = downloadByteText(download, language)
  const stageLabel = download.paused
    ? t('panel.downloadPaused')
    : download.stage === 'resolving'
      ? t('panel.downloadPreparing')
      : t('panel.downloadDownloading')
  const byteText = bytes
    ? bytes.total
      ? t('resources.downloadedOf', {
          downloaded: bytes.downloaded,
          total: bytes.total,
        })
      : t('resources.downloadedOnly', { downloaded: bytes.downloaded })
    : null
  const detail = [stageLabel, download.detail, byteText].filter(Boolean).join(' · ')
  const cancelLabel = removeLabel ?? t('panel.downloadCancel')

  return (
    <div className="flex items-center gap-2">
      <InstanceIcon iconKey={iconKey} size={20} className="self-center" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-[10px] text-fg" title={detail}>
            {download.title}
          </span>
          <span className="shrink-0 text-[10px] text-subtle">{Math.round(download.percent)}%</span>
          {onToggle && (
            <button
              type="button"
              className={cn(
                'focus-ring grid h-5 w-5 shrink-0 place-items-center rounded border transition-colors',
                download.paused
                  ? 'border-fg/20 bg-fg/10 text-fg hover:bg-fg/15'
                  : 'border-border bg-fg/[0.03] text-muted hover:bg-fg/10 hover:text-fg',
              )}
              aria-label={download.paused ? t('panel.downloadResume') : t('panel.downloadPause')}
              title={download.paused ? t('panel.downloadResume') : t('panel.downloadPause')}
              onClick={() => onToggle(download)}
            >
              {download.paused ? <PlayGlyph /> : <PauseGlyph />}
            </button>
          )}
          {onRemove && (
            <button
              type="button"
              className="focus-ring grid h-5 w-5 shrink-0 place-items-center rounded border border-border bg-fg/[0.03] text-muted transition-colors hover:bg-danger/15 hover:text-danger"
              aria-label={cancelLabel}
              title={cancelLabel}
              onClick={() => onRemove(download)}
            >
              <X size={12} />
            </button>
          )}
        </div>
        <ProgressBar value={download.percent} className="h-1" />
      </div>
    </div>
  )
}

function useSmoothedProgress(target: number, active: boolean): number {
  const [value, setValue] = useState(target)
  const valueRef = useRef(target)
  const targetRef = useRef(target)
  targetRef.current = target

  useEffect(() => {
    if (!active) {
      const goal = targetRef.current
      valueRef.current = goal
      setValue(goal)
      return
    }

    let frame = 0
    let last = performance.now()
    const tick = (now: number): void => {
      const delta = Math.min(0.1, Math.max(0, (now - last) / 1000))
      last = now
      const goal = targetRef.current
      const current = valueRef.current

      if (goal <= current + 0.05) {
        valueRef.current = goal
        setValue(goal)
      } else {
        // Догоняем проценты почти мгновенно, без заметного отставания полоски.
        const next = current + (goal - current) * (1 - Math.exp(-delta / 0.05))
        valueRef.current = next
        setValue(next)
      }
      frame = requestAnimationFrame(tick)
    }

    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [active])

  return value
}
