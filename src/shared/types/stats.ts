import type { LoaderType } from './instance'

/** Запись архивной статистики удалённой версии. */
export interface ArchivedInstancePlaytime {
  id: string
  name: string
  mcVersion: string
  loader: LoaderType
  playtimeSeconds: number
  deletedAt: number
  /** Иконка версии на момент удаления, чтобы она осталась в статистике. */
  iconKey?: string
}

/** Один запуск Minecraft. Хранится отдельно от версии, поэтому переживает удаление. */
export interface GameLaunchRecord {
  id: string
  instanceId: string
  name: string
  mcVersion: string
  loader: LoaderType
  startedAt: number
}

export interface PlaytimeArchive {
  archived: ArchivedInstancePlaytime[]
  launches: GameLaunchRecord[]
}
