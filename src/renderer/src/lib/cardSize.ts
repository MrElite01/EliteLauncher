import type { CardSize } from '@shared/types/settings'

/**
 * Стили карточек версий и заголовков групп для трёх размеров.
 * Все Tailwind-классы записаны целиком, чтобы их видел сканер стилей.
 */
export interface CardSizeStyle {
  /** Класс сетки карточек внутри группы. */
  grid: string
  /** Отступ между заголовком группы и карточками. */
  groupMargin: string
  groupTitle: string
  /** Карточка: внутренние отступы и зазор. */
  cardPadding: string
  cardGap: string
  /** Иконка блока Minecraft. */
  icon: number
  title: string
  loader: string
  badge: string
  corner: string
  skeletonGrid: string
}

export const CARD_SIZE_STYLES: Record<CardSize, CardSizeStyle> = {
  small: {
    // Ширина колонок фиксированная: при расширении окна карточки не растягиваются,
    // а добавляется новая колонка. Свободное место равномерно распределяется
    // между промежутками и краями ряда, чтобы отступы слева и справа совпадали.
    grid: 'grid-cols-[repeat(auto-fill,81px)] justify-evenly gap-x-[8.5px] gap-y-2',
    groupMargin: 'mb-1',
    groupTitle: 'text-[11px]',
    cardPadding: 'p-1',
    cardGap: 'gap-[10px]',
    icon: 73,
    title: 'text-[11px] leading-[1.12]',
    loader: 'text-[9px]',
    badge: 'text-[7px] leading-[13px]',
    corner: 'left-1 top-1 right-1',
    skeletonGrid: 'grid grid-cols-[repeat(auto-fill,81px)] justify-evenly gap-x-[8.5px] gap-y-2',
  },
  medium: {
    grid: 'grid-cols-[repeat(auto-fill,99px)] justify-evenly gap-x-[8.8px] gap-y-2',
    groupMargin: 'mb-1.5',
    groupTitle: 'text-[12px]',
    cardPadding: 'p-1.5',
    cardGap: 'gap-[10px]',
    icon: 87,
    title: 'text-[12px] leading-[1.13]',
    loader: 'text-[10px]',
    badge: 'text-[8px] leading-[14px]',
    corner: 'left-1.5 top-1.5 right-1.5',
    skeletonGrid: 'grid grid-cols-[repeat(auto-fill,99px)] justify-evenly gap-x-[8.8px] gap-y-2',
  },
  large: {
    grid: 'grid-cols-[repeat(auto-fill,124px)] justify-evenly gap-x-[11.5px] gap-y-2.5',
    groupMargin: 'mb-2',
    groupTitle: 'text-[13px]',
    cardPadding: 'p-1.5',
    cardGap: 'gap-[10px]',
    icon: 112,
    title: 'text-[13px] leading-[1.14]',
    loader: 'text-[11px]',
    badge: 'text-[9px] leading-[15px]',
    corner: 'left-1.5 top-1.5 right-1.5',
    skeletonGrid:
      'grid grid-cols-[repeat(auto-fill,124px)] justify-evenly gap-x-[11.5px] gap-y-2.5',
  },
}
