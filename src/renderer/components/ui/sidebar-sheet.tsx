import { forwardRef, useEffect, useRef, type HTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { Search, X } from 'lucide-react'
import { Button, type ButtonProps } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface SidebarSheetProps extends HTMLAttributes<HTMLElement> {
  /** The view's name, in the frame above the sheet. */
  name: string
  children: ReactNode
}

/**
 * A view of the Inbox's right-hand sidebar. The view's name lies in the frame, the panel-colored ground it shares with
 * the window's own buttons and the activity bar; the view itself is a sheet laid into that frame. The name's row is at
 * the top of the window, which is dragged by it, and holds nothing else, since the window's buttons take much of it: a
 * view's tools are in its `SidebarTools`, the sheet's first row, which has the whole width. Both rows have the same
 * height in every view, so switching views never moves a line.
 */
export const SidebarSheet = forwardRef<HTMLElement, SidebarSheetProps>(function SidebarSheet({ name, className, children, ...props }, ref) {
  return (
    <aside ref={ref} className={cn('flex h-full min-h-0 w-full min-w-0 flex-col border-l border-line bg-panel', className)} {...props}>
      <div className="app-drag flex h-(--window-row) shrink-0 items-center pl-3.5 pr-[max(0.875rem,calc(var(--window-controls)-var(--rail)+0.5rem))]">
        <h2 className="min-w-0 truncate text-[13.5px] font-semibold text-fg">{name}</h2>
      </div>
      <div className="sidebar-sheet flex min-h-0 flex-1 flex-col overflow-hidden bg-bg">{children}</div>
    </aside>
  )
})

/** The first row of a view's sheet: at its left what is open (a folder, a project, a chat), at its right the tools for it. */
export const SidebarTools = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function SidebarTools({ className, ...props }, ref) {
  return <div ref={ref} data-sidebar-tools="" className={cn('relative flex h-9 shrink-0 items-center gap-px border-b border-line pl-3.5 pr-1.5 text-[13px]', className)} {...props} />
})

/** A button of that row; `label` is its accessible name, and its tooltip unless it has a `title`. */
export const SidebarTool = forwardRef<HTMLButtonElement, ButtonProps & { label: string }>(function SidebarTool({ label, className, ...props }, ref) {
  return (
    <Button
      ref={ref}
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      className={cn('sidebar-tool cursor-pointer rounded-md text-fg-subtle aria-pressed:bg-active aria-pressed:text-fg data-[state=open]:bg-active data-[state=open]:text-fg', className)}
      {...props}
    />
  )
})

/** What is open, at the row's left, where it opens a menu of the others. Its text lines up with the view's name above. */
export const SIDEBAR_PICK = '-ml-1.5 flex h-[26px] min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-[13px] font-medium text-fg transition-colors hover:bg-hover data-[state=open]:bg-hover'
/** What the row's left says where there is nothing to choose. */
export const SIDEBAR_SAYS = 'min-w-0 flex-1 truncate text-fg-muted'

/** A search in place of the row's contents, so that nothing below it moves. It takes the keyboard as it opens. */
export function SidebarSearch({ label, closeLabel, value, onSearch, onClose, ...props }: {
  label: string
  closeLabel: string
  value: string
  onSearch: (value: string) => void
  onClose: () => void
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>): JSX.Element {
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => { field.current?.focus() }, [])
  return (
    <div className="-ml-2 flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md border border-accent bg-elevated pl-2 pr-px text-fg-subtle">
      <Search aria-hidden className="h-3.5 w-3.5 shrink-0" />
      <input
        ref={field}
        aria-label={label}
        value={value}
        onChange={(event) => onSearch(event.target.value)}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-subtle"
        {...props}
      />
      <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 cursor-pointer text-fg-subtle" aria-label={closeLabel} title={closeLabel} onClick={onClose}>
        <X aria-hidden className="h-3.5 w-3.5" />
      </Button>
    </div>
  )
}
