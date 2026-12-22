export type AccountType = 'offline' | 'ely'

/** Максимум оффлайн-профилей в одном лаунчере. */
export const MAX_OFFLINE_ACCOUNTS = 20

/** Куда добавлять новые скины: спрашивать, в текущий аккаунт или во все. */
export type SkinImportScope = 'ask' | 'account' | 'all'

export interface AccountSummary {
  id: string
  name: string
  type: AccountType
  uuid?: string
  createdAt?: number
  /**
   * Использовать скин Ely.by для этого аккаунта. Для оффлайн-аккаунтов
   * означает, что патч authlib будет искать текстуру по нику.
   */
  useElySkin: boolean
}

export interface AccountsSnapshot {
  accounts: AccountSummary[]
  activeId: string | null
}

/** Параметры создания оффлайн-аккаунта из модалки. */
export interface OfflineAccountOptions {
  /** Разрешить authlib искать скин Ely.by по нику при запуске игры. */
  useElySkin?: boolean
  /** Устаревшее имя параметра; оставлено для совместимости. */
  withElySkin?: boolean
}

export interface OfflineAccountResult {
  snapshot: AccountsSnapshot
  account: AccountSummary
  /** true, если скин Ely.by был найден и сохранён. */
  skinFound: boolean
}

export interface SkinSummary {
  id: string
  name: string
  createdAt: number
  /** PNG в виде data URL для превью в renderer. */
  dataUrl: string
}

export interface SkinsSnapshot {
  accountId: string
  activeSkinId: string | null
  skins: SkinSummary[]
}

/** Данные для входа в Ely.by при добавлении онлайн-аккаунта. */
export interface ElyAddInput {
  username: string
  password: string
  /** Код двухфакторной аутентификации, если он включён. */
  otp?: string
}

/** Данные аккаунта, которые main передаёт в аргументы запуска Java. */
export interface LaunchAccount {
  name: string
  uuid: string
  accessToken: string
  userType: 'legacy' | 'msa'
  xuid?: string
  /** false — отключить поиск недостающих скинов Ely.by по нику. */
  useElySkin: boolean
}
