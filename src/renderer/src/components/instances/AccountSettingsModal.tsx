import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  BarChart3,
  Check,
  Clock,
  Crown,
  ExternalLink,
  GripVertical,
  Loader2,
  LogIn,
  LogOut,
  Palette,
  Play,
  Trash2,
  Trophy,
  User,
  Users,
} from 'lucide-react'
import { MAX_OFFLINE_ACCOUNTS, type AccountSummary } from '@shared/types/account'
import type { PlaytimeArchive } from '@shared/types/stats'
import { useI18n, type TranslationKey } from '../../i18n'
import { describeError } from '../../lib/errors'
import { formatLaunchesCount, formatPlaytime } from '../../lib/format'
import { ipc, LauncherError } from '../../lib/ipc'
import { LOADER_LABELS } from '../../lib/loaders'
import { cn } from '../../lib/utils'
import { useAccountStore } from '../../store/account'
import { useInstancesStore } from '../../store/instances'
import { notify } from '../../store/notifications'
import { useSettingsStore } from '../../store/settings'
import { useSkinStore } from '../../store/skins'
import { Button, IconButton } from '../ui/Button'
import { Modal } from '../ui/Modal'
import { SkinHead } from '../ui/SkinHead'
import { Switch } from '../ui/Switch'
import { TextInput } from '../ui/TextInput'
import { ElyAccountModal } from './ElyAccountModal'
import { InstanceIcon } from './InstanceIcon'

type Busy = 'add' | 'switch' | 'remove' | null
type Tab = 'profile' | 'stats' | 'skins'
type CreateMode = 'offline' | 'ely'

interface StatsEntry {
  id: string
  name: string
  mcVersion: string
  loader: keyof typeof LOADER_LABELS
  playtimeSeconds: number
  iconKey?: string
  deleted: boolean
}

/** В списке профиля видно ровно 4 аккаунта: 4 строки по 52.5px и 3 зазора по 6px. */
const PROFILE_ACCOUNTS_MAX_HEIGHT = 4 * 52.5 + 3 * 6

export function AccountSettingsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n()
  const accounts = useAccountStore((state) => state.accounts)
  const activeId = useAccountStore((state) => state.activeId)
  const current = useAccountStore((state) => state.current)
  const addOffline = useAccountStore((state) => state.addOffline)
  const unlinkEly = useAccountStore((state) => state.unlinkEly)
  const reorder = useAccountStore((state) => state.reorder)
  const setActive = useAccountStore((state) => state.setActive)
  const remove = useAccountStore((state) => state.remove)
  const settings = useSettingsStore((state) => state.settings)

  const [tab, setTab] = useState<Tab>('profile')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState<string | null>(null)
  const [removeId, setRemoveId] = useState<string | null>(null)
  const [elyOpen, setElyOpen] = useState(false)
  const [dragAccountId, setDragAccountId] = useState<string | null>(null)
  const [dropAccountId, setDropAccountId] = useState<string | null>(null)
  const [createMode, setCreateMode] = useState<CreateMode>('offline')
  const listRef = useRef<HTMLUListElement | null>(null)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const offlineCount = useMemo(
    () => accounts.filter((account) => account.type === 'offline').length,
    [accounts],
  )
  const offlineLimitReached = offlineCount >= MAX_OFFLINE_ACCOUNTS

  useEffect(() => {
    if (!open) {
      setTab('profile')
      setBusy(null)
      setError(null)
      setName('')
      setRemoveId(null)
      setElyOpen(false)
      setCreateMode('offline')
      return
    }

    setCreateMode('offline')
  }, [open])

  const handleAddOffline = async (): Promise<void> => {
    if (offlineLimitReached) {
      notify.error(t('accounts.limitTitle'), t('accounts.limitDesc'))
      return
    }

    const nickname = name.trim()
    if (!/^[A-Za-z0-9_]{1,16}$/.test(nickname)) {
      setError(t('accounts.validation'))
      return
    }

    setBusy('add')
    setError(null)
    try {
      // Оффлайн-аккаунт создаётся без файла скина. Глобальная настройка
      // только разрешает authlib искать скин по нику при запуске.
      await addOffline(nickname, {
        useElySkin: settingsRef.current.alwaysCreateOfflineWithElySkin,
      })

      setName('')
      listRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (addError) {
      setError(accountError(addError, t))
    } finally {
      setBusy(null)
    }
  }

  const handleSwitch = async (accountId: string): Promise<void> => {
    if (accountId === activeId || busy) return
    setBusy('switch')
    setError(null)
    try {
      await setActive(accountId)
    } catch (switchError) {
      setError(accountError(switchError, t))
    } finally {
      setBusy(null)
    }
  }

  const handleRemove = async (accountId: string): Promise<void> => {
    setBusy('remove')
    setError(null)
    try {
      await remove(accountId)
      setRemoveId(null)
    } catch (removeError) {
      setError(accountError(removeError, t))
    } finally {
      setBusy(null)
    }
  }

  const handleAccountDrop = async (targetId: string, after: boolean): Promise<void> => {
    const draggedId = dragAccountId
    setDragAccountId(null)
    setDropAccountId(null)
    if (!draggedId || draggedId === targetId) return

    const ids = accounts.map((account) => account.id)
    const remaining = ids.filter((id) => id !== draggedId)
    const targetIndex = remaining.indexOf(targetId)
    if (targetIndex < 0) return
    remaining.splice(targetIndex + (after ? 1 : 0), 0, draggedId)

    try {
      await reorder(remaining)
    } catch (cause) {
      notify.error(t('common.error'), describeError(cause, t))
    }
  }

  const handleUnlinkEly = async (accountId: string): Promise<void> => {
    setBusy('remove')
    setError(null)
    try {
      await unlinkEly(accountId)
    } catch (unlinkError) {
      setError(accountError(unlinkError, t))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Modal
      open={open}
      title={t('accounts.title')}
      description={t('accounts.desc')}
      onClose={onClose}
      width="max-w-2xl"
    >
      <div className="mb-4 flex gap-1 rounded border border-border bg-bg/40 p-1">
        <TabButton
          active={tab === 'profile'}
          icon={<User size={13} />}
          label={t('accounts.tabProfile')}
          onClick={() => setTab('profile')}
        />
        <TabButton
          active={tab === 'skins'}
          icon={<Palette size={13} />}
          label={t('accounts.tabSkins')}
          onClick={() => setTab('skins')}
        />
        <TabButton
          active={tab === 'stats'}
          icon={<BarChart3 size={13} />}
          label={t('accounts.tabStats')}
          onClick={() => setTab('stats')}
        />
      </div>

      {/* Все вкладки лежат в одной ячейке сетки: высота окна определяется самой
          высокой из них (обычно «Профиль»), поэтому при переключении окно
          остаётся на месте и не съезжает вниз. */}
      <div className="grid">
        <div
          className={cn('col-start-1 row-start-1 space-y-5', tab !== 'profile' && 'invisible')}
          aria-hidden={tab !== 'profile'}
        >
          <section>
            <div className="mb-2 flex items-center gap-2">
              <Users size={13} className="text-accent-soft" />
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                {t('accounts.title')}
              </h3>
              <span className="text-[10px] text-subtle">{accounts.length}</span>
            </div>

            {accounts.length === 0 ? (
              <p className="rounded border border-dashed border-border/70 px-3 py-4 text-center text-[11px] text-muted">
                {t('accounts.empty')}
              </p>
            ) : (
              <ul
                ref={listRef}
                className="space-y-1.5 overflow-y-auto overscroll-contain pr-1"
                style={{ maxHeight: PROFILE_ACCOUNTS_MAX_HEIGHT }}
              >
                {accounts.map((account) => {
                  const active = account.id === activeId
                  const confirming = removeId === account.id
                  return (
                    <li
                      key={account.id}
                      draggable
                      onDragStart={(event) => {
                        if ((event.target as HTMLElement).closest('[data-account-action]')) {
                          event.preventDefault()
                          return
                        }
                        event.dataTransfer.effectAllowed = 'move'
                        event.dataTransfer.setData('text/plain', account.id)
                        setDragAccountId(account.id)
                        setDropAccountId(null)
                      }}
                      onDragEnd={() => {
                        setDragAccountId(null)
                        setDropAccountId(null)
                      }}
                      onDragOver={(event) => {
                        if (!dragAccountId || dragAccountId === account.id) return
                        event.preventDefault()
                        event.dataTransfer.dropEffect = 'move'
                        setDropAccountId(account.id)
                      }}
                      onDragLeave={(event) => {
                        const next = event.relatedTarget as Node | null
                        if (!next || !event.currentTarget.contains(next)) {
                          setDropAccountId((current) => (current === account.id ? null : current))
                        }
                      }}
                      onDrop={(event) => {
                        event.preventDefault()
                        const rect = event.currentTarget.getBoundingClientRect()
                        const after = event.clientY > rect.top + rect.height / 2
                        void handleAccountDrop(account.id, after)
                      }}
                      className={cn(
                        'flex cursor-grab items-center gap-2.5 rounded border px-2.5 py-2 transition-colors active:cursor-grabbing',
                        active
                          ? 'border-control/60 bg-control/[0.07]'
                          : 'border-border bg-card/60 hover:border-muted/50',
                        dragAccountId === account.id && 'opacity-40',
                        dropAccountId === account.id &&
                          dragAccountId !== account.id &&
                          'ring-1 ring-control/50',
                      )}
                    >
                      <GripVertical size={13} className="shrink-0 text-subtle/60" aria-hidden />
                      <button
                        type="button"
                        onClick={() => void handleSwitch(account.id)}
                        className="focus-ring flex min-w-0 flex-1 items-center gap-2.5 rounded text-left"
                        aria-pressed={active}
                      >
                        <SkinHead account={account} size={30} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            {account.type === 'ely' && (
                              <Crown size={11} className="shrink-0 text-warning" />
                            )}
                            <span className="truncate text-xs font-medium text-fg">
                              {account.name}
                            </span>
                            <span
                              className={cn(
                                'shrink-0 rounded px-1 py-0.5 text-[9px] font-medium uppercase tracking-wide',
                                account.type === 'ely'
                                  ? 'bg-accent/15 text-accent-soft'
                                  : 'bg-fg/[0.07] text-muted',
                              )}
                            >
                              {account.type === 'ely'
                                ? t('accounts.typeEly')
                                : t('accounts.typeOffline')}
                            </span>
                          </span>
                          <span className="mt-0.5 block truncate text-[10px] text-subtle">
                            {account.uuid
                              ? t('accounts.uuid', { uuid: account.uuid })
                              : t('accounts.active')}
                          </span>
                        </span>
                        {active && <Check size={14} className="shrink-0 text-accent-soft" />}
                      </button>

                      {confirming ? (
                        <div data-account-action className="flex shrink-0 items-center gap-1">
                          <Button
                            variant="danger"
                            size="sm"
                            disabled={busy !== null}
                            onClick={() => void handleRemove(account.id)}
                          >
                            {t('accounts.removeConfirm')}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busy !== null}
                            onClick={() => setRemoveId(null)}
                          >
                            {t('common.cancel')}
                          </Button>
                        </div>
                      ) : (
                        <div data-account-action className="flex shrink-0 items-center gap-1">
                          {account.type === 'ely' && (
                            <IconButton
                              label={t('accounts.elyUnlink')}
                              disabled={busy !== null}
                              onClick={() => void handleUnlinkEly(account.id)}
                              className="h-7 w-7"
                            >
                              <LogOut size={12} />
                            </IconButton>
                          )}
                          <IconButton
                            label={t('accounts.remove')}
                            disabled={busy !== null}
                            onClick={() => setRemoveId(account.id)}
                            className="h-7 w-7 hover:bg-danger/10 hover:text-danger"
                          >
                            <Trash2 size={12} />
                          </IconButton>
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          <section className="rounded border border-border bg-bg/40 p-3">
            <div className="flex gap-1 rounded border border-border bg-bg/40 p-1">
              <button
                type="button"
                role="tab"
                aria-selected={createMode === 'offline'}
                onClick={() => setCreateMode('offline')}
                className={cn(
                  'focus-ring flex h-8 flex-1 items-center justify-center gap-1.5 rounded text-[11px] font-medium transition-colors',
                  createMode === 'offline'
                    ? 'bg-control/15 text-fg'
                    : 'text-muted hover:bg-fg/[0.05] hover:text-fg',
                )}
              >
                <User size={13} />
                {t('accounts.createModeOffline')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={createMode === 'ely'}
                onClick={() => setCreateMode('ely')}
                className={cn(
                  'focus-ring flex h-8 flex-1 items-center justify-center gap-1.5 rounded text-[11px] font-medium transition-colors',
                  createMode === 'ely'
                    ? 'bg-control/15 text-fg'
                    : 'text-muted hover:bg-fg/[0.05] hover:text-fg',
                )}
              >
                <Crown size={13} />
                {t('accounts.createModeEly')}
              </button>
            </div>

            {createMode === 'ely' && (
              <p className="mt-2 text-[10px] leading-relaxed text-subtle">
                {t('accounts.createElyDesc')}
              </p>
            )}

            {createMode === 'offline' ? (
              <>
                <form
                  className="mt-2 flex gap-2"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void handleAddOffline()
                  }}
                >
                  <TextInput
                    value={name}
                    maxLength={16}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={t('accounts.nicknamePlaceholder')}
                    aria-label={t('accounts.nickname')}
                    onChange={(event) => {
                      setName(event.target.value)
                      setError(null)
                    }}
                  />
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={busy !== null || !name.trim() || offlineLimitReached}
                    title={offlineLimitReached ? t('accounts.limitDesc') : undefined}
                  >
                    {busy === 'add' ? <Loader2 size={12} className="animate-spin" /> : null}
                    {busy === 'add' ? t('accounts.adding') : t('accounts.addOffline')}
                  </Button>
                </form>
              </>
            ) : (
              <Button
                variant="outline"
                size="sm"
                className="mt-2.5"
                disabled={busy !== null}
                onClick={() => setElyOpen(true)}
              >
                <LogIn size={12} />
                {t('accounts.elyAdd')}
              </Button>
            )}
          </section>

          {error && (
            <p className="rounded border border-danger/40 bg-danger/10 px-3 py-2 text-[11px] text-danger">
              {error}
            </p>
          )}
        </div>
        <div
          className={cn('col-start-1 row-start-1', tab !== 'stats' && 'invisible')}
          aria-hidden={tab !== 'stats'}
        >
          <StatsTab />
        </div>
        <div
          className={cn('col-start-1 row-start-1', tab !== 'skins' && 'invisible')}
          aria-hidden={tab !== 'skins'}
        >
          <SkinsTab
            account={current}
            busy={busy !== null}
            onAddEly={() => setElyOpen(true)}
            onUnlink={handleUnlinkEly}
          />
        </div>
      </div>

      <ElyAccountModal
        open={elyOpen}
        onClose={() => setElyOpen(false)}
        onAdded={() => {
          setElyOpen(false)
          listRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
        }}
      />
    </Modal>
  )
}

function TabButton({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean
  icon: ReactNode
  label: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        'focus-ring flex h-8 flex-1 items-center justify-center gap-1.5 rounded text-[11px] font-medium transition-colors',
        active ? 'bg-control/15 text-fg' : 'text-muted hover:bg-fg/[0.05] hover:text-fg',
      )}
    >
      {icon}
      {label}
    </button>
  )
}

function StatsTab() {
  const { t, language } = useI18n()
  const instances = useInstancesStore((state) => state.instances)
  const [archive, setArchive] = useState<PlaytimeArchive>({ archived: [], launches: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [detailsOpen, setDetailsOpen] = useState(false)

  useEffect(() => {
    let active = true
    setLoading(true)
    void ipc.stats
      .archive()
      .then((data) => {
        if (active) setArchive(data)
      })
      .catch((loadError: unknown) => {
        if (active) setError(accountError(loadError, t))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [t])

  const liveIds = useMemo(() => new Set(instances.map((instance) => instance.id)), [instances])

  const stats = useMemo<StatsEntry[]>(() => {
    const live = instances.map((instance) => ({
      id: instance.id,
      name: instance.name,
      mcVersion: instance.mcVersion,
      loader: instance.loader,
      playtimeSeconds: instance.playtimeSeconds,
      iconKey: instance.iconKey,
      deleted: false,
    }))
    const deleted = archive.archived
      .filter((entry) => !liveIds.has(entry.id))
      .map((entry) => ({ ...entry, deleted: true }))
    return [...live, ...deleted].sort(
      (a, b) => b.playtimeSeconds - a.playtimeSeconds || a.name.localeCompare(b.name),
    )
  }, [archive.archived, instances, liveIds])

  const launchCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const launch of archive.launches) {
      counts.set(launch.instanceId, (counts.get(launch.instanceId) ?? 0) + 1)
    }
    return counts
  }, [archive.launches])

  const totalPlaytime = stats.reduce((sum, entry) => sum + entry.playtimeSeconds, 0)
  const favorite = stats.find((entry) => entry.playtimeSeconds > 0) ?? null

  return (
    <div className="space-y-3">
      {loading ? (
        <p className="py-6 text-center text-[11px] text-muted">{t('common.loading')}</p>
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-3">
            <StatCard
              icon={<BarChart3 size={13} />}
              label={t('accounts.playtimeTitle')}
              value={formatPlaytime(totalPlaytime, language)}
              description={t('accounts.playtimeDesc')}
            />
            <StatCard
              icon={<Trophy size={13} />}
              label={t('accounts.favoriteVersion')}
              value={favorite ? favorite.name : t('accounts.favoriteEmpty')}
              title={
                favorite
                  ? `${favorite.name} · ${formatPlaytime(favorite.playtimeSeconds, language)}${
                      favorite.deleted ? ` · ${t('accounts.deleted')}` : ''
                    }`
                  : undefined
              }
              description={
                favorite
                  ? `${formatPlaytime(favorite.playtimeSeconds, language)}${
                      favorite.deleted ? ` · ${t('accounts.deleted')}` : ''
                    }`
                  : t('accounts.favoriteDesc')
              }
            />
            <StatCard
              icon={<Play size={13} />}
              label={t('accounts.launches')}
              value={String(archive.launches.length)}
              description={t('accounts.launchesDesc')}
            />
          </div>

          <div className="flex justify-end">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setDetailsOpen((value) => !value)}
              aria-expanded={detailsOpen}
            >
              <BarChart3 size={12} />
              {detailsOpen ? t('accounts.hideDetails') : t('accounts.details')}
            </Button>
          </div>

          {detailsOpen && (
            <div className="space-y-3">
              <section className="rounded border border-border bg-bg/40 p-3">
                <h4 className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted">
                  {t('accounts.statsVersions')}
                </h4>
                {stats.length === 0 ? (
                  <p className="py-3 text-center text-[11px] text-muted">
                    {t('accounts.statsEmpty')}
                  </p>
                ) : (
                  <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                    {stats.map((entry) => (
                      <div
                        key={entry.id}
                        className={cn(
                          'rounded border px-2.5 py-2 text-[11px]',
                          entry.deleted
                            ? 'border-border/50 bg-fg/[0.02] text-muted opacity-60'
                            : 'border-border/60 bg-card/50',
                        )}
                      >
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <InstanceIcon iconKey={entry.iconKey} size={22} />
                          <span
                            className={cn(
                              'min-w-0 break-all font-medium leading-snug',
                              entry.deleted ? 'text-muted' : 'text-fg',
                            )}
                            title={entry.name}
                          >
                            {entry.name}
                          </span>
                          <span className="text-[10px] leading-snug text-subtle">
                            {entry.mcVersion} · {t(LOADER_LABELS[entry.loader])}
                          </span>
                          {entry.deleted && (
                            <span className="shrink-0 rounded bg-fg/[0.06] px-1 py-0.5 text-[8px] uppercase tracking-wide text-subtle">
                              {t('accounts.deleted')}
                            </span>
                          )}
                          <span className="inline-flex shrink-0 items-center gap-1 rounded bg-fg/[0.05] px-1.5 py-0.5 text-[10px] leading-4 tabular-nums text-fg/80">
                            <Clock size={10} className="text-subtle" />
                            {formatPlaytime(entry.playtimeSeconds, language)}
                          </span>
                          <span className="inline-flex shrink-0 items-center gap-1 rounded bg-fg/[0.05] px-1.5 py-0.5 text-[10px] leading-4 tabular-nums text-muted">
                            <Play size={10} className="text-subtle" />
                            {formatLaunchesCount(launchCounts.get(entry.id) ?? 0, language)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </>
      )}

      {error && (
        <p className="rounded border border-danger/40 bg-danger/10 px-3 py-2 text-[11px] text-danger">
          {error}
        </p>
      )}
    </div>
  )
}

function StatCard({
  icon,
  label,
  value,
  description,
  title,
}: {
  icon: ReactNode
  label: string
  value: string
  description: string
  title?: string
}) {
  return (
    <div className="min-w-0 rounded border border-border bg-bg/40 p-3">
      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
        {icon}
        <span className="truncate">{label}</span>
      </div>
      <p
        className="mt-1 truncate text-base font-semibold leading-tight text-fg"
        title={title ?? value}
      >
        {value}
      </p>
      <p className="mt-0.5 truncate text-[10px] text-subtle" title={description}>
        {description}
      </p>
    </div>
  )
}

function SkinsTab({
  account,
  busy,
  onAddEly,
  onUnlink,
}: {
  account: AccountSummary | null
  busy: boolean
  onAddEly: () => void
  onUnlink: (accountId: string) => Promise<void>
}) {
  const { t } = useI18n()
  const loadSkin = useSkinStore((state) => state.load)
  const setElySkin = useAccountStore((state) => state.setElySkin)
  const [skinBusy, setSkinBusy] = useState(false)
  const accountId = account?.id
  const accountName = account?.name
  const accountType = account?.type

  const toggleElySkin = async (enabled: boolean): Promise<void> => {
    if (!account) return
    setSkinBusy(true)
    try {
      await setElySkin(account.id, enabled)
      // Переключатель включён — сразу подтягиваем голову с Ely.by,
      // не дожидаясь истечения кэша.
      if (enabled) void loadSkin(account.name, { force: true })
    } catch (cause) {
      notify.error(t('common.error'), describeError(cause, t))
    } finally {
      setSkinBusy(false)
    }
  }

  // При открытии вкладки «Скины» принудительно обновляем текстуру,
  // чтобы свежезагруженный на Ely.by скин появился сразу.
  useEffect(() => {
    if (!accountId || !accountName || accountType !== 'ely') return
    void loadSkin(accountName, { force: true })
  }, [accountId, accountName, accountType, loadSkin])

  const open = (url: string): void => {
    void ipc.app.openExternal(url).catch((error: unknown) => {
      notify.error(t('common.error'), describeError(error, t))
    })
  }

  if (!account) {
    return (
      <p className="rounded border border-dashed border-border/70 px-3 py-8 text-center text-[11px] text-muted">
        {t('accounts.skinNoAccount')}
      </p>
    )
  }

  if (account.type !== 'ely') {
    return (
      <div className="space-y-3">
        <div>
          <div className="flex items-center gap-2">
            <Palette size={13} className="text-accent-soft" />
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted">
              {t('accounts.skinSection')}
            </h3>
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
            {t('accounts.skinOfflineHint')}
          </p>
        </div>
        <div className="flex items-center justify-between gap-3 rounded border border-border bg-bg/40 px-3 py-2">
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-fg">{t('accounts.useElySkin')}</p>
            <p className="mt-0.5 text-[10px] leading-relaxed text-subtle">
              {t('accounts.useElySkinDesc')}
            </p>
          </div>
          <Switch
            checked={account.useElySkin === true}
            onCheckedChange={(value) => void toggleElySkin(value)}
            disabled={busy || skinBusy}
            label={t('accounts.useElySkin')}
          />
        </div>
        <Button variant="primary" onClick={onAddEly} disabled={busy}>
          <Crown size={13} />
          {t('accounts.elyAdd')}
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <div>
        <div className="flex items-center gap-2">
          <Palette size={13} className="text-accent-soft" />
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted">
            {t('accounts.skinSection')}
          </h3>
        </div>
        <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
          {t('accounts.skinOnlineHint', { name: account.name })}
        </p>
      </div>

      <ElySkinPreview account={account} />

      <div className="grid gap-2 sm:grid-cols-2">
        <Button variant="primary" onClick={() => open('https://ely.by/skins/add')} disabled={busy}>
          <ExternalLink size={13} />
          {t('accounts.elyUpload')}
        </Button>
        <Button variant="secondary" onClick={() => void onUnlink(account.id)} disabled={busy}>
          <LogOut size={13} />
          {t('accounts.elyUnlink')}
        </Button>
      </div>

      <p className="rounded border border-border bg-bg/40 px-3 py-2 text-[10px] leading-relaxed text-subtle">
        {t('accounts.skinSiteNote')}
      </p>
    </div>
  )
}

/**
 * Превью головы скина Ely.by. Сырая текстура 64×64 приходит с skinsystem.ely.by,
 * поэтому вырезаем лицо и слой шляпы через background-position и увеличиваем
 * с pixelated-рендерингом.
 */
function ElySkinPreview({ account }: { account: AccountSummary }) {
  const { t } = useI18n()

  return (
    <div className="flex items-center gap-3 rounded border border-border bg-bg/40 p-3">
      <SkinHead account={account} size={64} />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 text-[11px] font-medium text-fg">
          <Crown size={12} className="text-warning" />
          {account.name}
        </p>
        <p className="mt-0.5 text-[10px] text-subtle">{t('accounts.typeEly')}</p>
      </div>
    </div>
  )
}

function accountError(error: unknown, translate: (key: TranslationKey) => string): string {
  if (error instanceof LauncherError && error.code !== 'UNKNOWN' && error.message) {
    console.error('[elite]', error.code, error.details ?? error.message)
    return error.message
  }
  return describeError(error, translate)
}
