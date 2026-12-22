/**
 * The title row every view of the Inbox's right-hand sidebar has, so switching views never moves the line under it:
 * the same height, padding and dividing line, its buttons at the same right edge. The view's own content starts below.
 * It is at the top of the window, which is dragged by it, and leaves room for the window's own buttons at its end (they
 * reach over the activity bar's 2.75rem first).
 */
export const SIDEBAR_TITLE_ROW =
  'app-drag flex h-(--window-row) shrink-0 items-center gap-0.5 border-b border-line pl-3 pr-[max(0.375rem,calc(var(--window-controls)-2.5rem))]'
/** The view's name in that row. */
export const SIDEBAR_TITLE_TEXT = 'min-w-0 flex-1 truncate text-[11px] font-medium uppercase tracking-wide text-fg-muted'
