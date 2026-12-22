import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown, Download, Package } from 'lucide-react'
import type { ModrinthSearchHit } from '@shared/types/modrinth'
import { useI18n } from '../../i18n'
import { LOADER_LABELS } from '../../lib/loaders'
import { cn } from '../../lib/utils'
import { useInstancesStore } from '../../store/instances'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'

export function ModTargetsModal({
  project,
  initialInstanceIds,
  onClose,
  onConfirm,
}: {
  project: ModrinthSearchHit | null
  initialInstanceIds: string[]
  onClose: () => void
  onConfirm: (instanceIds: string[]) => void
}) {
  const { t } = useI18n()
  const instances = useInstancesStore((state) => state.instances)
  const [selected, setSelected] = useState<Set<string>>(new Set(initialInstanceIds))
  const [expanded, setExpanded] = useState(false)

  const projectId = project?.projectId ?? ''
  const initialKey = initialInstanceIds.join('|')
  useEffect(() => {
    setSelected(new Set(initialKey ? initialKey.split('|') : []))
    setExpanded(false)
  }, [projectId, initialKey])

  const rows = useMemo(
    () =>
      [...instances].sort((left, right) =>
        left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }),
      ),
    [instances],
  )

  if (!project) return null

  const selectedRows = rows.filter((instance) => selected.has(instance.id))

  const toggle = (instanceId: string): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(instanceId)) next.delete(instanceId)
      else next.add(instanceId)
      return next
    })
  }

  return (
    <Modal
      open
      title={t('mods.targetsTitle', { name: project.title })}
      description={t('mods.targetsDesc')}
      onClose={onClose}
      width="max-w-xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={selected.size === 0}
            onClick={() => onConfirm([...selected])}
          >
            <Download size={13} />
            {t('mods.installSelected', { count: selected.size })}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {selected.size > 1 && (
          <div className="overflow-hidden rounded border border-border bg-card">
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              aria-expanded={expanded}
              className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left text-[11px] text-fg transition-colors hover:bg-fg/[0.04]"
            >
              <span>{t('mods.selectedCount', { count: selected.size })}</span>
              <ChevronDown
                size={12}
                className={cn('text-subtle transition-transform', expanded && 'rotate-180')}
              />
            </button>
            {expanded && (
              <ul className="space-y-1 border-t border-border px-2.5 py-2">
                {selectedRows.map((instance) => (
                  <li key={instance.id} className="flex items-center gap-2 text-[10px]">
                    <Check size={10} className="shrink-0 text-success" />
                    <span className="min-w-0 flex-1 truncate text-fg">{instance.name}</span>
                    <span className="shrink-0 text-subtle">
                      {instance.mcVersion} · {t(LOADER_LABELS[instance.loader])}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {rows.length === 0 ? (
          <p className="rounded border border-warning/35 bg-warning/10 px-3 py-2 text-[11px] text-warning">
            {t('mods.noInstances')}
          </p>
        ) : (
          <div className="max-h-[46vh] space-y-1.5 overflow-y-auto pr-1">
            {rows.map((instance) => {
              const checked = selected.has(instance.id)
              return (
                <button
                  key={instance.id}
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  onClick={() => toggle(instance.id)}
                  className={cn(
                    'focus-ring flex w-full cursor-pointer items-center gap-2 rounded border px-2.5 py-2 text-left transition-colors',
                    checked
                      ? 'border-control/60 bg-control/10'
                      : 'border-border bg-card hover:border-control/40 hover:bg-elevated',
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      'grid h-3.5 w-3.5 shrink-0 place-items-center rounded-[3px] border transition-colors',
                      checked ? 'border-control bg-control text-white' : 'border-border bg-bg/60',
                    )}
                  >
                    {checked && <Check size={9} strokeWidth={3} />}
                  </span>

                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded border border-border bg-bg/60 text-accent-soft">
                    <Package size={14} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11px] font-medium text-fg">
                      {instance.name}
                    </span>
                    <span className="mt-0.5 block truncate text-[9px] text-subtle">
                      {instance.mcVersion} · {t(LOADER_LABELS[instance.loader])}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>
    </Modal>
  )
}
