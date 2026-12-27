import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react'
import type { Instance } from '@shared/types/instance'
import type {
  ModInstallProgress,
  ModInstallResult,
  ModrinthSearchHit,
} from '@shared/types/modrinth'
import { useI18n } from '../../i18n'
import { describeError } from '../../lib/errors'
import { ipc } from '../../lib/ipc'
import { LOADER_LABELS } from '../../lib/loaders'
import { cn } from '../../lib/utils'
import { useInstancesStore } from '../../store/instances'
import { notify } from '../../store/notifications'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { ProgressBar } from '../ui/ProgressBar'

type Step = 'installing' | 'done'

interface TargetOutcome {
  instance: Instance
  result?: ModInstallResult
  error?: string
  cancelled?: boolean
}

export function ModInstallModal({
  project,
  instanceIds,
  force = false,
  onClose,
  onInstalled,
}: {
  project: ModrinthSearchHit | null
  instanceIds: string[]
  /** «Всё равно установить»: разрешить несовместимую версию. */
  force?: boolean
  onClose: () => void
  onInstalled?: (instanceId: string) => Promise<void> | void
}) {
  const { t } = useI18n()
  const projectId = project?.projectId ?? ''
  const selectionKey = instanceIds.join('|')

  const tRef = useRef(t)
  tRef.current = t
  const onInstalledRef = useRef(onInstalled)
  onInstalledRef.current = onInstalled

  const [step, setStep] = useState<Step>('installing')
  const [outcomes, setOutcomes] = useState<TargetOutcome[]>([])
  const [progress, setProgress] = useState<ModInstallProgress | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const activeIdRef = useRef<string | null>(null)
  const stopRef = useRef(false)
  const [activeId, setActiveId] = useState<string | null>(null)

  useEffect(() => {
    if (!project) return
    let active = true
    stopRef.current = false
    setCancelling(false)
    setStep('installing')
    setOutcomes([])
    setProgress(null)

    const targets = instanceIds
      .map((id) => useInstancesStore.getState().instances.find((instance) => instance.id === id))
      .filter((instance): instance is Instance => Boolean(instance))

    void (async () => {
      const results: TargetOutcome[] = []
      for (const instance of targets) {
        if (!active) return
        if (stopRef.current) {
          results.push({ instance, cancelled: true })
          continue
        }
        activeIdRef.current = instance.id
        setActiveId(instance.id)
        setProgress(null)
        try {
          const result = await ipc.mods.install(instance.id, projectId, {
            title: project.title,
            ...(force ? { force: true } : {}),
          })
          if (result.installed.length === 0 && stopRef.current) {
            results.push({ instance, cancelled: true })
          } else if (result.installed.length === 0) {
            results.push({ instance, result })
            notify.info(
              tRef.current('mods.installSkipped'),
              result.skipped[0]?.reason ?? tRef.current('mods.installSkippedDesc'),
            )
          } else {
            results.push({ instance, result })
            notify.success(
              tRef.current('mods.installedTitle'),
              tRef.current('mods.installedCount', {
                count: result.installed.length,
                skipped: result.skipped.length,
              }),
            )
          }
          try {
            await onInstalledRef.current?.(instance.id)
          } catch {
            // Ошибка обновления списка не должна превращать успешную установку в ошибку.
          }
        } catch (cause) {
          if (stopRef.current) {
            results.push({ instance, cancelled: true })
          } else {
            results.push({ instance, error: describeError(cause, tRef.current) })
          }
        }
      }
      if (!active) return
      activeIdRef.current = null
      setActiveId(null)
      setCancelling(false)
      setOutcomes(results)
      setStep('done')
    })()

    return () => {
      active = false
      activeIdRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, projectId, selectionKey, force])

  useEffect(() => {
    if (!projectId) return
    return ipc.mods.onProgress((next) => {
      if (next.projectId === projectId && next.instanceId === activeIdRef.current) {
        if (next.stage === 'cancelled') {
          // Отмену могли запустить и из списка фоновых загрузок.
          stopRef.current = true
        }
        setProgress(next)
      }
    })
  }, [projectId])

  if (!project) return null

  const targetInstances = instanceIds
    .map((id) => useInstancesStore.getState().instances.find((instance) => instance.id === id))
    .filter((instance): instance is Instance => Boolean(instance))
  const target = targetInstances.length === 1 ? targetInstances[0] : null

  const cancelInstall = async (): Promise<void> => {
    if (step !== 'installing') {
      onClose()
      return
    }
    if (cancelling) return
    const instanceId = activeIdRef.current
    if (!instanceId) {
      onClose()
      return
    }
    setCancelling(true)
    try {
      const stopped = await ipc.resources.cancel(instanceId, projectId)
      if (stopped) stopRef.current = true
      else setCancelling(false)
    } catch {
      setCancelling(false)
    }
  }

  const stageLabel = progress
    ? progress.stage === 'resolving'
      ? t('mods.stage.resolving')
      : progress.stage === 'downloading'
        ? t('mods.stage.downloading')
        : progress.stage === 'cancelled'
          ? t('mods.installCancelledTitle')
          : t('mods.stage.done')
    : ''

  const allCancelled = outcomes.length > 0 && outcomes.every((outcome) => outcome.cancelled)
  const anyInstalled = outcomes.some((outcome) => (outcome.result?.installed.length ?? 0) > 0)
  const title =
    step === 'done'
      ? allCancelled
        ? t('mods.installCancelledTitle')
        : anyInstalled
          ? t('mods.installedTitle')
          : outcomes.some((outcome) => outcome.error)
            ? t('common.error')
            : t('mods.installSkipped')
      : t('mods.installTargetTitle', { name: project.title })

  const description =
    target && step !== 'done'
      ? `${target.name} · Minecraft ${target.mcVersion} · ${t(LOADER_LABELS[target.loader])}`
      : targetInstances.length > 1 && step !== 'done'
        ? t('mods.targetsCount', { count: targetInstances.length })
        : project.title

  return (
    <Modal
      open
      title={title}
      description={description}
      onClose={onClose}
      width="max-w-xl"
      busy={step === 'installing'}
      footer={
        step === 'done' ? (
          <Button variant="secondary" onClick={onClose}>
            {t('common.close')}
          </Button>
        ) : (
          <Button variant="ghost" onClick={() => void cancelInstall()} disabled={cancelling}>
            {cancelling && <Loader2 size={12} className="animate-spin" />}
            {t('common.cancel')}
          </Button>
        )
      }
    >
      <div className="space-y-3">
        {step === 'installing' && (
          <div className="space-y-2">
            <p className="flex items-center gap-2 text-[11px] text-muted">
              <Loader2 size={13} className="animate-spin text-accent-soft" />
              {activeId
                ? t('mods.installingTo', {
                    name: targetInstances.find((instance) => instance.id === activeId)?.name ?? '',
                  })
                : t('mods.installing')}
            </p>
            {progress && (
              <>
                <ProgressBar value={progress.percent} />
                <div className="flex items-center justify-between gap-2 text-[10px]">
                  <span className="min-w-0 truncate text-muted">
                    {stageLabel}
                    {progress.title ? ` · ${progress.title}` : ''}
                  </span>
                  <span className="shrink-0 text-subtle">{Math.round(progress.percent)}%</span>
                </div>
              </>
            )}
          </div>
        )}

        {step === 'done' && (
          <div className="space-y-1.5">
            {outcomes.map((outcome) => {
              const emptyResult =
                !outcome.error &&
                !outcome.cancelled &&
                Boolean(outcome.result) &&
                outcome.result?.installed.length === 0
              return (
                <div
                  key={outcome.instance.id}
                  className={cn(
                    'flex items-start gap-2 rounded border px-2.5 py-2 text-[10px] leading-relaxed',
                    outcome.error
                      ? 'border-danger/35 bg-danger/10 text-danger'
                      : outcome.cancelled
                        ? 'border-warning/35 bg-warning/10 text-warning'
                        : emptyResult
                          ? 'border-border bg-card text-muted'
                          : 'border-success/35 bg-success/10 text-success',
                  )}
                >
                  {outcome.error ? (
                    <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                  ) : outcome.cancelled ? (
                    <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                  ) : emptyResult ? (
                    <AlertTriangle size={13} className="mt-0.5 shrink-0 text-warning" />
                  ) : (
                    <CheckCircle2 size={13} className="mt-0.5 shrink-0" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-fg">
                      {outcome.instance.name}
                    </span>
                    {outcome.error ? (
                      <span className="block">{outcome.error}</span>
                    ) : outcome.cancelled ? (
                      <>
                        <span className="block">{t('mods.installCancelledTitle')}</span>
                        <span className="mt-0.5 block text-[9px] leading-relaxed opacity-80">
                          {t('mods.installCancelledDesc')}
                        </span>
                      </>
                    ) : emptyResult ? (
                      <>
                        <span className="block">{t('mods.installSkipped')}</span>
                        <span className="mt-0.5 block text-[9px] leading-relaxed opacity-80">
                          {outcome.result?.skipped[0]?.reason ?? t('mods.installSkippedDesc')}
                        </span>
                      </>
                    ) : (
                      <span className="block">
                        {t('mods.installedCount', {
                          count: outcome.result?.installed.length ?? 0,
                          skipped: outcome.result?.skipped.length ?? 0,
                        })}
                      </span>
                    )}
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </Modal>
  )
}
