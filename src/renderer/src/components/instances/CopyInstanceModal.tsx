import { useEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react'
import type { CopyInstanceOptions } from '@shared/types/instance'
import { INSTANCE_NAME_MAX_LENGTH } from '@shared/constants'
import { useI18n, type TranslationKey } from '../../i18n'
import { describeError } from '../../lib/errors'
import { useInstancesStore } from '../../store/instances'
import { notify } from '../../store/notifications'
import { useSettingsStore } from '../../store/settings'
import { useUiStore } from '../../store/ui'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { SelectInput, TextInput } from '../ui/TextInput'
import { InstanceIcon } from './InstanceIcon'

type ContentKey = Exclude<keyof CopyInstanceOptions, 'name' | 'groupId'>

const CONTENT_KEYS: ContentKey[] = [
  'copyPlaytime',
  'copySaves',
  'copyOptions',
  'copyResourcePacks',
  'copyScreenshots',
  'copyShaderPacks',
  'copyServers',
  'copyMods',
]

const CONTENT_LABELS: Record<ContentKey, TranslationKey> = {
  copyPlaytime: 'copy.playtime',
  copySaves: 'copy.saves',
  copyOptions: 'copy.options',
  copyResourcePacks: 'copy.resourcePacks',
  copyScreenshots: 'copy.screenshots',
  copyShaderPacks: 'copy.shaderPacks',
  copyServers: 'copy.servers',
  copyMods: 'copy.mods',
}

const ALL_CONTENT: Record<ContentKey, boolean> = {
  copyPlaytime: true,
  copySaves: true,
  copyOptions: true,
  copyResourcePacks: true,
  copyScreenshots: true,
  copyShaderPacks: true,
  copyServers: true,
  copyMods: true,
}

const NAME_LIMIT = INSTANCE_NAME_MAX_LENGTH

/** Название по умолчанию: «<имя> (копия)», обрезанное до лимита карточки. */
function defaultCopyName(name: string): string {
  const suffix = ' (копия)'
  if (name.length + suffix.length <= NAME_LIMIT) return `${name}${suffix}`
  return `${name.slice(0, NAME_LIMIT - suffix.length).trimEnd()}${suffix}`
}

export function CopyInstanceModal() {
  const { t } = useI18n()
  const id = useUiStore((state) => state.copyInstanceId)
  const close = useUiStore((state) => state.closeCopy)
  const instances = useInstancesStore((state) => state.instances)
  const copyInstance = useInstancesStore((state) => state.copyInstance)
  const groups = useSettingsStore((state) => state.settings.groups)

  const instance = instances.find((item) => item.id === id) ?? null

  const [name, setName] = useState('')
  const [groupId, setGroupId] = useState('')
  const [content, setContent] = useState<Record<ContentKey, boolean>>(ALL_CONTENT)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const initializedFor = useRef<string | null>(null)

  useEffect(() => {
    if (!instance) {
      initializedFor.current = null
      return
    }
    if (initializedFor.current === instance.id) return
    initializedFor.current = instance.id
    setName(defaultCopyName(instance.name))
    setGroupId('')
    setContent(ALL_CONTENT)
    setError(null)
    setBusy(false)
  }, [instance])

  if (!instance) return null

  const allChecked = CONTENT_KEYS.every((key) => content[key])

  const toggleAll = (): void => {
    const next = !allChecked
    setContent(
      CONTENT_KEYS.reduce(
        (result, key) => ({ ...result, [key]: next }),
        {} as Record<ContentKey, boolean>,
      ),
    )
  }

  const toggleOne = (key: ContentKey): void => {
    setContent((current) => ({ ...current, [key]: !current[key] }))
  }

  const submit = async (): Promise<void> => {
    const trimmed = name.trim()
    if (!trimmed) {
      setError(t('copy.nameRequired'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const created = await copyInstance(instance.id, {
        name: trimmed,
        groupId: groupId || undefined,
        ...content,
      })
      notify.success(t('copy.createdTitle'), t('copy.createdDesc', { name: created.name }))
      close()
    } catch (cause) {
      setError(describeError(cause, t))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      title={t('copy.title')}
      description={t('copy.desc')}
      onClose={close}
      width="max-w-lg"
      busy={busy}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy}>
            <Copy size={13} />
            {busy ? t('copy.copying') : t('copy.submit')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-3 rounded border border-border bg-card p-2.5">
          <InstanceIcon size={52} iconKey={instance.iconKey} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12px] font-medium text-fg" title={instance.name}>
              {instance.name}
            </p>
            <p className="mt-0.5 text-[10px] text-subtle">
              {instance.loader === 'vanilla'
                ? `${t('loader.vanilla')} · Minecraft ${instance.mcVersion}`
                : `${instance.loader} · Minecraft ${instance.mcVersion}`}
            </p>
          </div>
        </div>

        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-muted">{t('copy.name')}</span>
          <TextInput
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setError(null)
            }}
            maxLength={NAME_LIMIT}
            disabled={busy}
          />
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-muted">{t('copy.group')}</span>
          <SelectInput
            value={groupId}
            onChange={(event) => setGroupId(event.target.value)}
            disabled={busy}
          >
            <option value="">{t('groups.ungrouped')}</option>
            {groups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </SelectInput>
        </label>

        <div className="space-y-2 rounded border border-border bg-card p-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-medium text-fg">{t('copy.content')}</p>
            <button
              type="button"
              onClick={toggleAll}
              disabled={busy}
              className="focus-ring rounded px-1.5 py-0.5 text-[10px] font-medium text-control hover:bg-fg/[0.06] disabled:pointer-events-none disabled:opacity-40"
            >
              {allChecked ? t('copy.deselectAll') : t('copy.selectAll')}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
            {CONTENT_KEYS.map((key) => (
              <label
                key={key}
                className="flex cursor-pointer items-center gap-2 text-[11px] text-fg"
              >
                <input
                  type="checkbox"
                  checked={content[key]}
                  onChange={() => toggleOne(key)}
                  disabled={busy}
                  className="h-3.5 w-3.5 accent-[rgb(var(--control))]"
                />
                {t(CONTENT_LABELS[key])}
              </label>
            ))}
          </div>
        </div>

        {error && (
          <p className="rounded border border-danger/30 bg-danger/10 px-2 py-1.5 text-[11px] text-danger">
            {error}
          </p>
        )}

        <p className="text-[10px] leading-relaxed text-subtle">{t('copy.note')}</p>
      </div>
    </Modal>
  )
}
