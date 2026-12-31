import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, Download, FileArchive, Loader2, Minus, Search } from 'lucide-react'
import type { InspectedDropFile, Instance } from '@shared/types/instance'
import { useI18n } from '../../i18n'
import { dropFileLoaderCompatibility, type CompatibilityCheck } from '../../lib/compatibility'
import { describeError } from '../../lib/errors'
import { ipc } from '../../lib/ipc'
import { LOADER_LABELS } from '../../lib/loaders'
import { cn } from '../../lib/utils'
import { useInstancesStore } from '../../store/instances'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { TextInput } from '../ui/TextInput'
import { InstanceIcon } from './InstanceIcon'

interface InspectionEntry {
  files: InspectedDropFile[]
  error?: string
}

interface InstanceChecks {
  /** Совместимость каждого перетащенного файла с версией. */
  resources: CompatibilityCheck[]
  /** Индексы файлов, совместимых с версией. */
  compatible: number[]
}

/** Выбранные файлы для установки в конкретную версию. */
export interface ResourceInstallTarget {
  instanceId: string
  files: File[]
}

function normalizePath(value: string): string {
  return value
    .trim()
    .replace(/[\\/]+/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase()
}

/** Сопоставляет проверенный файл (включая файлы из папок) с перетащенным элементом. */
function matchResourceIndex(
  inspectedPath: string,
  inspectedName: string,
  resourcePaths: string[],
  resourceNames: string[],
): number {
  const normalized = normalizePath(inspectedPath)
  if (normalized) {
    let exact = -1
    let nested = -1
    let nestedLength = -1
    for (let index = 0; index < resourcePaths.length; index += 1) {
      const base = resourcePaths[index]
      if (!base) continue
      if (normalized === base) {
        exact = index
        break
      }
      if (normalized.startsWith(`${base}/`) && base.length > nestedLength) {
        nested = index
        nestedLength = base.length
      }
    }
    if (exact >= 0) return exact
    if (nested >= 0) return nested
  }

  const name = inspectedName.trim().toLowerCase()
  if (name) {
    const matches: number[] = []
    resourceNames.forEach((resourceName, index) => {
      if (resourceName === name) matches.push(index)
    })
    if (matches.length === 1) return matches[0] ?? -1
  }

  // Если перетащен один элемент, все проверки относим к нему, даже когда
  // система не сообщила путь (например, для папки).
  if (resourcePaths.length === 1) return 0
  return -1
}

/**
 * Выбор версий при перетаскивании файлов на пустое место главного экрана.
 * В отличие от установки мода из каталога, здесь можно отметить сразу
 * несколько версий, отфильтровать список поиском и для каждой версии выбрать
 * нужные файлы. Показываются все версии; предупреждаются только несовпадения
 * загрузчика модов.
 */
export function ResourceTargetsModal({
  files,
  onClose,
  onConfirm,
}: {
  files: File[]
  onClose: () => void
  onConfirm: (targets: ResourceInstallTarget[]) => void | Promise<void>
}) {
  const { t } = useI18n()
  const instances = useInstancesStore((state) => state.instances)
  const [selected, setSelected] = useState<Record<string, number[]>>({})
  const [query, setQuery] = useState('')
  const [inspected, setInspected] = useState<Record<string, InspectionEntry>>({})
  const [checking, setChecking] = useState(true)
  const generationRef = useRef(0)

  const rows = useMemo(
    () =>
      [...instances].sort((left, right) =>
        left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }),
      ),
    [instances],
  )

  const [resourcePaths, setResourcePaths] = useState<string[]>(() => files.map(() => ''))
  useEffect(() => {
    let cancelled = false
    setResourcePaths(files.map(() => ''))
    void Promise.all(
      files.map((file) =>
        ipc.instances
          .pathForFile(file)
          .then(normalizePath)
          .catch(() => ''),
      ),
    ).then((paths) => {
      if (!cancelled) setResourcePaths(paths)
    })
    return () => {
      cancelled = true
    }
  }, [files])
  const resourceNames = useMemo(() => files.map((file) => file.name.trim().toLowerCase()), [files])

  const filesKey = files.map((file) => `${file.name}:${file.size}:${file.lastModified}`).join('|')
  const instanceIdsKey = rows.map((instance) => instance.id).join('|')

  useEffect(() => {
    const generation = ++generationRef.current
    setSelected({})
    setInspected({})
    if (rows.length === 0 || files.length === 0) {
      setChecking(false)
      return
    }
    setChecking(true)
    let cancelled = false
    void Promise.all(
      rows.map(async (instance) => {
        try {
          const inspectedFiles = await ipc.instances.inspectDrops(instance.id, files)
          return [instance.id, { files: inspectedFiles }] as const
        } catch (cause) {
          return [instance.id, { files: [], error: describeError(cause, t) }] as const
        }
      }),
    ).then((entries) => {
      if (cancelled || generationRef.current !== generation) return
      setInspected(Object.fromEntries(entries))
      setChecking(false)
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesKey, instanceIdsKey])

  const isChecking = checking || rows.some((instance) => !inspected[instance.id])

  const checks = useMemo(() => {
    const map = new Map<string, InstanceChecks>()
    if (isChecking) return map
    for (const instance of rows) {
      const info = inspected[instance.id]
      const reasonsByResource: string[][] = files.map(() => [])
      for (const file of info?.files ?? []) {
        const resourceIndex = matchResourceIndex(
          file.path,
          file.fileName,
          resourcePaths,
          resourceNames,
        )
        if (resourceIndex < 0) continue
        const check = dropFileLoaderCompatibility(file, instance, t)
        if (!check.compatible && check.reason) {
          const reasons = reasonsByResource[resourceIndex]
          if (reasons && !reasons.includes(check.reason)) reasons.push(check.reason)
        }
      }

      const resourceChecks: CompatibilityCheck[] = reasonsByResource.map((reasons) =>
        reasons.length > 0
          ? { compatible: false, reason: reasons.join('; ') }
          : { compatible: true },
      )
      const compatible: number[] = []
      resourceChecks.forEach((check, index) => {
        if (check.compatible) compatible.push(index)
      })
      map.set(instance.id, { resources: resourceChecks, compatible })
    }
    return map
  }, [rows, inspected, isChecking, t, files, resourcePaths, resourceNames])

  const compatibleCount = isChecking
    ? 0
    : rows.filter((instance) => (checks.get(instance.id)?.compatible.length ?? 0) > 0).length

  const needle = query.trim().toLowerCase()
  const filteredRows = useMemo(() => {
    if (!needle) return rows
    return rows.filter((instance) => {
      const loader = t(LOADER_LABELS[instance.loader]).toLowerCase()
      return (
        instance.name.toLowerCase().includes(needle) ||
        instance.mcVersion.toLowerCase().includes(needle) ||
        loader.includes(needle)
      )
    })
  }, [rows, needle, t])

  const selectedRows = rows.filter((instance) => (selected[instance.id]?.length ?? 0) > 0)
  const force = selectedRows.some((instance) => {
    const rowChecks = checks.get(instance.id)?.resources ?? []
    return (selected[instance.id] ?? []).some((index) => rowChecks[index]?.compatible === false)
  })

  const toggleVersion = (instanceId: string): void => {
    setSelected((current) => {
      const next = { ...current }
      if ((current[instanceId]?.length ?? 0) === files.length) {
        delete next[instanceId]
        return next
      }
      next[instanceId] = files.map((_, index) => index)
      return next
    })
  }

  const toggleResource = (instanceId: string, index: number): void => {
    setSelected((current) => {
      const currentIndexes = current[instanceId] ?? []
      const nextIndexes = currentIndexes.includes(index)
        ? currentIndexes.filter((item) => item !== index)
        : [...currentIndexes, index].sort((left, right) => left - right)
      const next = { ...current }
      if (nextIndexes.length === 0) delete next[instanceId]
      else next[instanceId] = nextIndexes
      return next
    })
  }

  /** Массово отмечает все файлы для показанных версий. */
  const selectAllForRows = (targetRows: Instance[]): void => {
    setSelected((current) => {
      const next = { ...current }
      const indexes = files.map((_, index) => index)
      for (const instance of targetRows) {
        if (indexes.length > 0) next[instance.id] = indexes
        else delete next[instance.id]
      }
      return next
    })
  }

  const confirmSelection = (): void => {
    const targets: ResourceInstallTarget[] = []
    for (const instance of rows) {
      const indexes = selected[instance.id]
      if (!indexes || indexes.length === 0) continue
      const selectedFiles = [...indexes]
        .sort((left, right) => left - right)
        .map((index) => files[index])
        .filter((file): file is File => Boolean(file))
      if (selectedFiles.length > 0) {
        targets.push({ instanceId: instance.id, files: selectedFiles })
      }
    }
    if (targets.length > 0) void onConfirm(targets)
  }

  return (
    <Modal
      open
      title={t('drop.targetsTitle')}
      description={t('drop.targetsDesc', { count: files.length })}
      onClose={onClose}
      width="max-w-xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant={force ? 'secondary' : 'primary'}
            disabled={selectedRows.length === 0 || isChecking}
            onClick={confirmSelection}
          >
            <Download size={13} />
            {force
              ? t('mods.installAnyway')
              : t('drop.targetsInstall', { count: selectedRows.length })}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="rounded border border-border bg-card px-2.5 py-2">
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
            {t('drop.filesTitle', { count: files.length })}
          </p>
          <ul className="max-h-[72px] space-y-0.5 overflow-y-auto pr-1">
            {files.map((file, index) => (
              <li
                key={`${file.name}-${index}`}
                className="flex items-center gap-1.5 text-[10px] text-fg"
              >
                <FileArchive size={11} className="shrink-0 text-subtle" />
                <span className="min-w-0 flex-1 truncate" title={file.name}>
                  {file.name}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="relative">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle"
          />
          <TextInput
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('drop.targetsSearch')}
            aria-label={t('drop.targetsSearch')}
            className="!pl-7"
          />
        </div>

        {isChecking ? (
          <p className="flex items-center justify-center gap-2 rounded border border-border bg-card px-3 py-6 text-[11px] text-subtle">
            <Loader2 size={13} className="animate-spin text-accent-soft" />
            {t('mods.checking')}
          </p>
        ) : rows.length === 0 ? (
          <p className="rounded border border-warning/35 bg-warning/10 px-3 py-2 text-[11px] text-warning">
            {t('mods.noInstances')}
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <span className="text-[10px] text-subtle">
                {t('mods.compatibleCount', { compatible: compatibleCount, total: rows.length })}
              </span>
              <button
                type="button"
                disabled={filteredRows.length === 0}
                onClick={() => selectAllForRows(filteredRows)}
                className="focus-ring rounded px-1.5 py-1 text-[10px] text-muted transition-colors hover:bg-fg/[0.05] hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
              >
                {t('drop.targetsSelectAll')}
              </button>
            </div>

            {selectedRows.length > 0 && (
              <div className="flex items-center justify-between gap-2 text-[10px] text-muted">
                <span>{t('mods.selectedCount', { count: selectedRows.length })}</span>
                <button
                  type="button"
                  onClick={() => setSelected({})}
                  className="focus-ring rounded px-1.5 py-0.5 text-[10px] text-muted transition-colors hover:bg-fg/[0.05] hover:text-fg"
                >
                  {t('common.reset')}
                </button>
              </div>
            )}

            {filteredRows.length === 0 ? (
              <p className="rounded border border-border bg-card px-3 py-3 text-center text-[11px] text-subtle">
                {t('drop.listEmpty')}
              </p>
            ) : (
              <div className="max-h-[40vh] space-y-1.5 overflow-y-auto pr-1">
                {filteredRows.map((instance) => {
                  const instanceChecks = checks.get(instance.id)
                  const resourceChecks = instanceChecks?.resources ?? []
                  const selectedIndexes = selected[instance.id] ?? []
                  const allSelected = selectedIndexes.length === files.length
                  const someSelected = selectedIndexes.length > 0 && !allSelected
                  const anyIncompatibleSelected = selectedIndexes.some(
                    (index) => resourceChecks[index]?.compatible === false,
                  )
                  const noCompatibleResources = (instanceChecks?.compatible.length ?? 0) === 0
                  return (
                    <div
                      key={instance.id}
                      className={cn(
                        'overflow-hidden rounded border transition-colors',
                        selectedIndexes.length > 0
                          ? anyIncompatibleSelected
                            ? 'border-warning/60 bg-warning/10'
                            : 'border-control/60 bg-control/10'
                          : noCompatibleResources
                            ? 'border-warning/25 bg-card'
                            : 'border-border bg-card',
                      )}
                    >
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={allSelected ? true : someSelected ? 'mixed' : false}
                        onClick={() => toggleVersion(instance.id)}
                        className={cn(
                          'focus-ring flex w-full cursor-pointer items-center gap-2 px-2.5 py-2 text-left transition-colors',
                          selectedIndexes.length === 0 &&
                            (noCompatibleResources
                              ? 'hover:border-warning/50 hover:bg-elevated'
                              : 'hover:bg-elevated'),
                        )}
                      >
                        <span
                          aria-hidden
                          className={cn(
                            'grid h-3.5 w-3.5 shrink-0 place-items-center rounded-[3px] border transition-colors',
                            allSelected || someSelected
                              ? anyIncompatibleSelected
                                ? 'border-warning bg-warning text-bg'
                                : 'border-control bg-control text-white'
                              : 'border-border bg-bg/60',
                          )}
                        >
                          {allSelected ? (
                            <Check size={9} strokeWidth={3} />
                          ) : someSelected ? (
                            <Minus size={9} strokeWidth={3} />
                          ) : null}
                        </span>

                        <span className="grid h-7 w-7 shrink-0 place-items-center overflow-hidden rounded border border-border bg-bg/60 p-0.5">
                          <InstanceIcon iconKey={instance.iconKey} size={22} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[11px] font-medium text-fg">
                            {instance.name}
                          </span>
                          <span className="mt-0.5 block truncate text-[9px] text-subtle">
                            {instance.mcVersion} · {t(LOADER_LABELS[instance.loader])}
                          </span>
                        </span>
                        {someSelected && (
                          <span className="shrink-0 rounded bg-bg/60 px-1.5 py-0.5 text-[9px] tabular-nums text-muted">
                            {selectedIndexes.length}/{files.length}
                          </span>
                        )}
                      </button>

                      <div className="space-y-0.5 border-t border-border/60 px-2 py-1.5">
                        {files.map((file, index) => {
                          const resourceCheck = resourceChecks[index]
                          const resourceIncompatible = resourceCheck?.compatible === false
                          const resourceSelected = selectedIndexes.includes(index)
                          return (
                            <button
                              key={`${file.name}-${index}`}
                              type="button"
                              role="checkbox"
                              aria-checked={resourceSelected}
                              onClick={() => toggleResource(instance.id, index)}
                              className={cn(
                                'focus-ring flex w-full cursor-pointer items-start gap-1.5 rounded px-1.5 py-1 text-left transition-colors hover:bg-fg/[0.05]',
                                resourceSelected && resourceIncompatible && 'bg-warning/[0.06]',
                              )}
                            >
                              <span
                                aria-hidden
                                className={cn(
                                  'mt-0.5 grid h-3 w-3 shrink-0 place-items-center rounded-[3px] border transition-colors',
                                  resourceSelected
                                    ? resourceIncompatible
                                      ? 'border-warning bg-warning text-bg'
                                      : 'border-control bg-control text-white'
                                    : 'border-border bg-bg/60',
                                )}
                              >
                                {resourceSelected && <Check size={8} strokeWidth={3} />}
                              </span>
                              <FileArchive
                                size={10}
                                className={cn(
                                  'mt-0.5 shrink-0',
                                  resourceIncompatible ? 'text-warning' : 'text-subtle',
                                )}
                              />
                              <span className="min-w-0 flex-1">
                                <span
                                  className={cn(
                                    'block truncate text-[10px]',
                                    resourceSelected ? 'text-fg' : 'text-muted',
                                  )}
                                  title={file.name}
                                >
                                  {file.name}
                                </span>
                                {resourceIncompatible && resourceCheck?.reason && (
                                  <span
                                    className="mt-0.5 flex items-start gap-1 text-[9px] leading-relaxed text-warning"
                                    title={resourceCheck.reason}
                                  >
                                    <AlertTriangle size={10} className="mt-0.5 shrink-0" />
                                    <span className="min-w-0 break-words">
                                      {resourceCheck.reason}
                                    </span>
                                  </span>
                                )}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
