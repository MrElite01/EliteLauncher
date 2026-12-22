/** Пользовательский значок версии, загруженный из файла. */
export interface CustomIcon {
  /** Ключ вида `custom:<id>`, который хранится в instance.cfg. */
  key: string
  /** Человекочитаемое имя (имя исходного файла). */
  name: string
  /** PNG, уже приведённый к разумному размеру, в виде data URL. */
  dataUrl: string
}

export const CUSTOM_ICON_PREFIX = 'custom:'

export function isCustomIconKey(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(CUSTOM_ICON_PREFIX)
}
