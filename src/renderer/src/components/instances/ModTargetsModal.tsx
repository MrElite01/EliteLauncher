import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Check, ChevronDown, Download, Package } from 'lucide-react'
import type { ModrinthSearchHit } from '@shared/types/modrinth'
import { useI18n } from '../../i18n'
import { searchHitCompatibility, type CompatibilityCheck } from '../../lib/compatibility'
import { LOADER_LABELS } from '../../lib/loaders'
import { cn } from '../../lib/utils'
import { useInstancesStore } from '../../store/instances'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'

export function ModTargetsModal({
  project,
  initialInstanceIds,
  initialShowAll = false,
  onClose,
  onConfirm,
}: {
  project: ModrinthSearchHit | null
  initialInstanceIds: string[]
  /** Показать несовместимые версии сразу (перетащили неподходящий мод). */
  initialShowAll?: boolean
  onClose: () => void
  onConfirm: (instanceIds: string[], force: boolean) => void
}) {
  const { t } = useI18n()
  const instances = useInstancesStore((state) => state.instances)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [expanded, setExpanded] = useState(false)
  const [showAll, setShowAll] = useState(Boolean(initialShowAll))

  const projectId = project?.projectId ?? ''
  const initialKey = initialInstanceIds.join('|')

  const rows = useMemo(
    () =>
      [...instances].sort((left, right) =>
        left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }),
      ),
    [instances],
  )

  const checks = useMemo(() => {
    const map = new Map<string, CompatibilityCheck>()
    if (!project) return map
    for (const instance of rows) {
      map.set(instance.id, searchHitCompatibility(project, instance, t))
    }
    return map
  }, [rows, project, t])

  useEffect(() => {
    setShowAll(Boolean(initialShowAll))
    setExpanded(false)
    const ids = initialKey ? initialKey.split('|') : []
    if (!project) {
      setSelected(new Set())
      return
    }
    const compatibleIds = new Set(
      rows
        .filter((instance) => searchHitCompatibility(project, instance, t).compatible)
        .map((instance) => instance.id),
    )
    setSelected(new Set(ids.filter((id) => initialShowAll || compatibleIds.has(id))))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, initialKey, initialShowAll])

  if (!project) return null

  const compatibleCount = rows.filter(
    (instance) => checks.get(instance.id)?.compatible !== false,
  ).length
  const visibleRows = showAll
    ? rows
    : rows.filter((instance) => checks.get(instance.id)?.compatible !== false)
  const selectedRows = rows.filter((instance) => selected.has(instance.id))
  const force = selectedRows.some((instance) => checks.get(instance.id)?.compatible === false)

  const toggle = (instanceId: string): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(instanceId)) next.delete(instanceId)
      else next.add(instanceId)
      return next
    })
  }

  const toggleShowAll = (): void => {
    const next = !showAll
    setShowAll(next)
    if (!next) {
      setExpanded(false)
      // Скрытые несовместимые версии не должны оставаться выбранными.
      setSelected((current) => {
        const filtered = new Set<string>()
        for (const id of current) {
          if (checks.get(id)?.compatible !== false) filtered.add(id)
        }
        return filtered
      })
    }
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
            variant={force ? 'secondary' : 'primary'}
            disabled={selected.size === 0}
            onClick={() => onConfirm([...selected], force)}
          >
            <Download size={13} />
            {force ? t('mods.installAnyway') : t('mods.installSelected', { count: selected.size })}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[10px] text-subtle">
            {t('mods.compatibleCount', { compatible: compatibleCount, total: rows.length })}
          </span>
          <button
            type="button"
            role="checkbox"
            aria-checked={showAll}
            onClick={toggleShowAll}
            className="focus-ring flex items-center gap-1.5 rounded px-1.5 py-1 text-[10px] text-muted transition-colors hover:text-fg"
          >
            <span
              aria-hidden
              className={cn(
                'grid h-3 w-3 place-items-center rounded-[3px] border transition-colors',
                showAll ? 'border-control bg-control text-white' : 'border-border bg-bg/60',
              )}
            >
              {showAll && <Check size={8} strokeWidth={3} />}
            </span>
            {t('mods.showAllVersions')}
          </button>
        </div>

        {rows.length > 0 && compatibleCount === 0 && !showAll && (
          <p className="rounded border border-warning/35 bg-warning/10 px-3 py-2 text-[11px] leading-relaxed text-warning">
            {t('mods.noCompatibleInstances')}
          </p>
        )}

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
                {selectedRows.map((instance) => {
                  const check = checks.get(instance.id)
                  return (
                    <li key={instance.id} className="flex items-start gap-2 text-[10px]">
                      {check?.compatible === false ? (
                        <AlertTriangle size={11} className="mt-0.5 shrink-0 text-warning" />
                      ) : (
                        <Check size={10} className="mt-0.5 shrink-0 text-success" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-fg">{instance.name}</span>
                        {check?.compatible === false && check.reason && (
                          <span className="block text-warning">{check.reason}</span>
                        )}
                      </span>
                      <span className="shrink-0 text-subtle">
                        {instance.mcVersion} · {t(LOADER_LABELS[instance.loader])}
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        )}

        {rows.length === 0 ? (
          <p className="rounded border border-warning/35 bg-warning/10 px-3 py-2 text-[11px] text-warning">
            {t('mods.noInstances')}
          </p>
        ) : visibleRows.length === 0 ? (
          <p className="rounded border border-border bg-card px-3 py-3 text-center text-[11px] text-subtle">
            {t('drop.listEmpty')}
          </p>
        ) : (
          <div className="max-h-[46vh] space-y-1.5 overflow-y-auto pr-1">
            {visibleRows.map((instance) => {
              const checked = selected.has(instance.id)
              const check = checks.get(instance.id)
              const incompatible = check?.compatible === false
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
                      ? incompatible
                        ? 'border-warning/60 bg-warning/10'
                        : 'border-control/60 bg-control/10'
                      : incompatible
                        ? 'border-warning/25 bg-card hover:border-warning/50 hover:bg-elevated'
                        : 'border-border bg-card hover:border-control/40 hover:bg-elevated',
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      'grid h-3.5 w-3.5 shrink-0 place-items-center rounded-[3px] border transition-colors',
                      checked
                        ? incompatible
                          ? 'border-warning bg-warning text-bg'
                          : 'border-control bg-control text-white'
                        : 'border-border bg-bg/60',
                    )}
                  >
                    {checked && <Check size={9} strokeWidth={3} />}
                  </span>

                  <span
                    className={cn(
                      'grid h-7 w-7 shrink-0 place-items-center rounded border bg-bg/60',
                      incompatible
                        ? 'border-warning/30 text-warning'
                        : 'border-border text-accent-soft',
                    )}
                  >
                    {incompatible ? <AlertTriangle size={14} /> : <Package size={14} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11px] font-medium text-fg">
                      {instance.name}
                    </span>
                    <span className="mt-0.5 block truncate text-[9px] text-subtle">
                      {instance.mcVersion} · {t(LOADER_LABELS[instance.loader])}
                    </span>
                    {incompatible && check?.reason && (
                      <span
                        className="mt-0.5 block truncate text-[9px] text-warning"
                        title={check.reason}
                      >
                        {check.reason}
                      </span>
                    )}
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
