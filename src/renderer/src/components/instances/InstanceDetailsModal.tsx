import { useState } from 'react'
import {
  Calendar,
  ChevronDown,
  Clock,
  Image,
  Package,
  Settings2,
  Sparkles,
  type LucideIcon,
} from 'lucide-react'
import { useI18n } from '../../i18n'
import { formatDate, formatHours } from '../../lib/format'
import { LOADER_LABELS } from '../../lib/loaders'
import { cn } from '../../lib/utils'
import { useInstancesStore } from '../../store/instances'
import { useUiStore } from '../../store/ui'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { LoaderIcon } from './LoaderIcon'

export function InstanceDetailsModal() {
  const { t, language } = useI18n()
  const id = useUiStore((state) => state.detailsInstanceId)
  const close = useUiStore((state) => state.closeDetails)
  const instances = useInstancesStore((state) => state.instances)

  const instance = instances.find((item) => item.id === id) ?? null
  if (!instance) return null

  const modFiles = instance.modFiles ?? []
  const shaderFiles = instance.shaderFiles ?? []
  const resourcePackFiles = instance.resourcePackFiles ?? []

  return (
    <Modal
      open
      title={t('details.title')}
      description={t('details.desc')}
      onClose={close}
      width="max-w-lg"
      footer={
        <Button variant="secondary" onClick={close}>
          {t('common.close')}
        </Button>
      }
    >
      <div className="max-h-[68vh] space-y-3 overflow-y-auto pr-1">
        <div className="flex items-center gap-3 rounded border border-border bg-card p-2.5">
          <LoaderIcon loader={instance.loader} size={52} />
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-fg" title={instance.name}>
              {instance.name}
            </h3>
            <p className="mt-0.5 truncate text-[11px] text-muted">
              {t(LOADER_LABELS[instance.loader])} · Minecraft {instance.mcVersion}
            </p>
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-1.5">
          <InfoTile
            icon={Calendar}
            label={t('details.installedAt')}
            value={formatDate(instance.installedAt, language)}
          />
          <InfoTile
            icon={Clock}
            label={t('details.playtimeHours')}
            value={formatHours(instance.playtimeSeconds, language)}
          />
          <InfoTile icon={Package} label={t('details.minecraft')} value={instance.mcVersion} />
          <InfoTile
            icon={Settings2}
            label={t('details.loaderVersion')}
            value={
              instance.loaderVersion
                ? `${t(LOADER_LABELS[instance.loader])} ${instance.loaderVersion}`
                : t(LOADER_LABELS[instance.loader])
            }
          />
        </dl>

        <div className="space-y-1.5">
          <FileAccordion
            icon={Package}
            title={t('details.mods')}
            files={modFiles}
            emptyLabel={t('details.emptyMods')}
          />
          <FileAccordion
            icon={Sparkles}
            title={t('details.shaders')}
            files={shaderFiles}
            emptyLabel={t('details.emptyShaders')}
          />
          <FileAccordion
            icon={Image}
            title={t('details.resourcePacks')}
            files={resourcePackFiles}
            emptyLabel={t('details.emptyResourcePacks')}
          />
        </div>
      </div>
    </Modal>
  )
}

function InfoTile({
  icon: Icon,
  label,
  value,
}: {
  icon: LucideIcon
  label: string
  value: string
}) {
  return (
    <div className="rounded border border-border bg-card px-2.5 py-2">
      <dt className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-subtle">
        <Icon size={11} className="shrink-0" />
        <span className="truncate">{label}</span>
      </dt>
      <dd className="mt-1 truncate text-[11px] font-medium text-fg" title={value}>
        {value}
      </dd>
    </div>
  )
}

function FileAccordion({
  icon: Icon,
  title,
  files,
  emptyLabel,
}: {
  icon: LucideIcon
  title: string
  files: string[]
  emptyLabel: string
}) {
  const [open, setOpen] = useState(false)

  return (
    <div className="overflow-hidden rounded border border-border bg-card">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="focus-ring flex w-full items-center gap-2 px-2.5 py-2 text-left transition-colors hover:bg-fg/[0.04]"
      >
        <Icon size={13} className="shrink-0 text-subtle" />
        <span className="text-[11px] font-medium text-fg">{title}</span>
        <span className="rounded bg-fg/[0.07] px-1.5 text-[10px] leading-4 text-muted">
          {files.length}
        </span>
        <ChevronDown
          size={13}
          className={cn(
            'ml-auto shrink-0 text-subtle transition-transform duration-150',
            open && 'rotate-180',
          )}
        />
      </button>

      {open &&
        (files.length === 0 ? (
          <p className="border-t border-border/70 px-2.5 py-2 text-[10px] text-subtle">
            {emptyLabel}
          </p>
        ) : (
          <ul className="max-h-36 overflow-y-auto border-t border-border/70 py-1">
            {files.map((file, index) => (
              <li
                key={`${file}-${index}`}
                title={file}
                className="truncate px-2.5 py-0.5 font-mono text-[10px] leading-4 text-muted"
              >
                {file}
              </li>
            ))}
          </ul>
        ))}
    </div>
  )
}
