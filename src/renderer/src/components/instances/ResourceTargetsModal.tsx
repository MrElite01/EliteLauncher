import { useMemo, useState } from 'react'
import { Check, Download, FileArchive, Search } from 'lucide-react'
import { useI18n } from '../../i18n'
import { LOADER_LABELS } from '../../lib/loaders'
import { cn } from '../../lib/utils'
import { useInstancesStore } from '../../store/instances'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { TextInput } from '../ui/TextInput'
import { InstanceIcon } from './InstanceIcon'

/**
 * Выбор версий при перетаскивании файлов на пустое место главного экрана.
 * В отличие от установки мода из каталога, здесь можно отметить сразу
 * несколько версий и отфильтровать список поиском.
 */
export function ResourceTargetsModal({
  files,
  onClose,
  onConfirm,
}: {
  files: File[]
  onClose: () => void
  onConfirm: (instanceIds: string[]) => void | Promise<void>
}) {
  const { t } = useI18n()
  const instances = useInstancesStore((state) => state.instances)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')

  const rows = useMemo(
    () =>
      [...instances].sort((left, right) =>
        left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }),
      ),
    [instances],
  )

  const needle = query.trim().toLowerCase()
  const visibleRows = useMemo(() => {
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
            variant="primary"
            disabled={selected.size === 0}
            onClick={() => void onConfirm([...selected])}
          >
            <Download size={13} />
            {t('drop.targetsInstall', { count: selected.size })}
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

        {rows.length === 0 ? (
          <p className="rounded border border-warning/35 bg-warning/10 px-3 py-2 text-[11px] text-warning">
            {t('mods.noInstances')}
          </p>
        ) : visibleRows.length === 0 ? (
          <p className="rounded border border-border bg-card px-3 py-3 text-center text-[11px] text-subtle">
            {t('drop.listEmpty')}
          </p>
        ) : (
          <div className="max-h-[40vh] space-y-1.5 overflow-y-auto pr-1">
            {visibleRows.map((instance) => {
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
                </button>
              )
            })}
          </div>
        )}
      </div>
    </Modal>
  )
}
