import { cn } from '@/lib/utils'

/**
 * One look for everything that opens as a menu: right-click menus, dropdown menus and select lists.
 *
 * A row of one line is 28px, so that with the 12px separators every separator still falls on the same sub-pixel at a
 * fractional scale (see menu-separator.ts); a row with a second line grows. An icon placed directly in a row is sized
 * and colored by `.menu-row` in index.css, thin and faint until its row is pointed at, so a menu gives only the icon.
 * The row's highlight is drawn there too. Those rules sit in the components layer: a class on the row or the
 * icon itself (a warning's color, say) still wins.
 */
export const MENU_ROW_CLASS = cn(
  'menu-row relative flex min-h-7 cursor-default select-none items-center gap-2.5 rounded-[7px] px-[9px] py-1 text-[13px] leading-5 text-fg outline-none',
  'data-[disabled]:pointer-events-none data-[disabled]:opacity-40'
)

/** Quiet like any other row until it is pointed at, then red. */
export const MENU_DESTRUCTIVE_CLASS = 'menu-row-destructive data-[highlighted]:bg-danger/10 data-[highlighted]:text-danger'

/** A row whose check sits in the icon column, so its label lines up with those of rows with an icon. */
export const MENU_CHECKED_ROW_CLASS = 'pl-[34px]'
export const MENU_CHECK_CLASS = 'absolute left-[9px] top-1 flex h-5 w-[15px] items-center justify-center'

/** For a row with a second line, whose icon and check stay level with the first. */
export const MENU_TALL_ROW_CLASS = 'items-start py-1.5'

export const MENU_SURFACE_CLASS =
  'soft-menu z-50 overflow-hidden rounded-xl border bg-elevated [animation:mde-menu-in_90ms_ease-out]'

export const MENU_PADDING_CLASS = 'p-[5px]'

/** The heading of a group of rows. */
export const MENU_LABEL_CLASS = 'px-[9px] pb-1 pt-1.5 text-[11.5px] font-medium leading-4 text-fg-subtle'

/** What a row says at its end: a key, a time, a count. */
export const MENU_HINT_CLASS = 'ml-auto shrink-0 pl-5 text-xs tabular-nums text-fg-subtle'

/** Keeps a menu off the edge of the window. */
export const MENU_EDGE = 8
