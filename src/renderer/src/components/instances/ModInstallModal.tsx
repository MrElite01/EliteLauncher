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
}

export function ModInstallModal({
  project,
  instanceIds,
  onClose,
  onInstalled,
}: {
  project: ModrinthSearchHit | null
  instanceIds: string[]
  onClose: () => void
  onInstalled?: (instanceId: string) => Promise<void> | void
}) {
  const { t } = useI18n()
  const projectId = project?.projectId ?? ''
  const selectionKey = instanceIds.join('|')

  const [step, setStep] = useState<Step>('installing')
  const [outcomes, setOutcomes] = useState<TargetOutcome[]>([])
  const [progress, setProgress] = useState<ModInstallProgress | null>(null)
  const activeIdRef = useRef<string | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)

  useEffect(() => {
    if (!project) return
    let active = true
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
        activeIdRef.current = instance.id
        setActiveId(instance.id)
        setProgress(null)
        try {
          const result = await ipc.mods.install(instance.id, projectId)
          results.push({ instance, result })
          notify.success(
            t('mods.installedTitle'),
            t('mods.installedCount', {
              count: result.installed.length,
              skipped: result.skipped.length,
            }),
          )
          await onInstalled?.(instance.id)
        } catch (cause) {
          results.push({ instance, error: describeError(cause, t) })
        }
      }
      if (!active) return
      activeIdRef.current = null
      setActiveId(null)
      setOutcomes(results)
      setStep('done')
    })()

    return () => {
      active = false
      activeIdRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, projectId, selectionKey, t])

  useEffect(() => {
    if (!project) return
    return ipc.mods.onProgress((next) => {
      if (next.projectId === projectId && next.instanceId === activeIdRef.current) {
        setProgress(next)
      }
    })
  }, [project, projectId])

  if (!project) return null

  const targetInstances = instanceIds
    .map((id) => useInstancesStore.getState().instances.find((instance) => instance.id === id))
    .filter((instance): instance is Instance => Boolean(instance))
  const target = targetInstances.length === 1 ? targetInstances[0] : null

  const stageLabel = progress
    ? progress.stage === 'resolving'
      ? t('mods.stage.resolving')
      : progress.stage === 'downloading'
        ? t('mods.stage.downloading')
        : t('mods.stage.done')
    : ''

  const title =
    step === 'done'
      ? t('mods.installedTitle')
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
        <Button variant="ghost" onClick={onClose} disabled={step === 'installing'}>
          {step === 'done' ? t('common.close') : t('common.cancel')}
        </Button>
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
            {outcomes.map((outcome) => (
              <div
                key={outcome.instance.id}
                className={cn(
                  'flex items-start gap-2 rounded border px-2.5 py-2 text-[10px] leading-relaxed',
                  outcome.error
                    ? 'border-danger/35 bg-danger/10 text-danger'
                    : 'border-success/35 bg-success/10 text-success',
                )}
              >
                {outcome.error ? (
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                ) : (
                  <CheckCircle2 size={13} className="mt-0.5 shrink-0" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-fg">
                    {outcome.instance.name}
                  </span>
                  <span className="block">
                    {outcome.error ??
                      t('mods.installedCount', {
                        count: outcome.result?.installed.length ?? 0,
                        skipped: outcome.result?.skipped.length ?? 0,
                      })}
                  </span>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}
