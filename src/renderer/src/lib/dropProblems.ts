import type { InspectedDropFile, Instance } from '@shared/types/instance'
import type { Translate } from '../i18n'
import { dropFileLoaderCompatibility } from './compatibility'

/**
 * Файл, который нельзя молча установить: неизвестный тип, повреждённый
 * архив или несовместимость загрузчика модов с выбранной сборкой.
 * Несовпадение версии Minecraft или формата ресурспака установке не мешает,
 * а дубликаты отсеиваются ещё до этой проверки.
 */
export function hasDropProblem(
  file: InspectedDropFile,
  instance: Pick<Instance, 'loader' | 'mcVersion'>,
  t: Translate,
  options: { ignoreLoader?: boolean } = {},
): boolean {
  if (file.kind === 'unknown' || file.inspectionError) return true
  if (options.ignoreLoader) return false
  return !dropFileLoaderCompatibility(file, instance, t).compatible
}
