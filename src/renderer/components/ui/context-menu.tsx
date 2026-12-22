import * as React from 'react'
import * as ContextMenuPrimitive from '@radix-ui/react-context-menu'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { MENU_SEPARATOR_CLASS } from './menu-separator'

/**
 * A right-click menu's rows are 28px, so that with the 12px separators every separator still falls on the same
 * sub-pixel at a fractional scale (see menu-separator.ts). The icons are drawn here, thin and faint until their row
 * is pointed at, so a menu gives only the icon itself. Only an icon directly in the row is styled.
 */
const ROW_CLASS = cn(
  'flex h-7 cursor-default select-none items-center gap-2.5 whitespace-nowrap rounded-[7px] px-[9px] text-[13px] leading-5 text-fg outline-none',
  'data-[disabled]:pointer-events-none data-[disabled]:opacity-40',
  '[&>svg]:size-[15px] [&>svg]:shrink-0 [&>svg]:stroke-[1.75] [&>svg]:text-fg-subtle'
)

const HIGHLIGHT_CLASS = 'data-[highlighted]:bg-hover data-[highlighted]:[&>svg]:text-fg'

const CONTENT_CLASS =
  'z-50 min-w-[11rem] overflow-hidden rounded-xl border bg-elevated p-[5px] soft-menu context-menu [animation:mde-menu-in_90ms_ease-out]'

/** Keeps a menu off the edge of the window. */
const EDGE = 8

export const ContextMenu = ContextMenuPrimitive.Root
export const ContextMenuTrigger = ContextMenuPrimitive.Trigger
export const ContextMenuSub = ContextMenuPrimitive.Sub

export const ContextMenuSubTrigger = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.SubTrigger>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.SubTrigger>
>(({ className, children, ...props }, ref) => (
  <ContextMenuPrimitive.SubTrigger
    ref={ref}
    className={cn(ROW_CLASS, HIGHLIGHT_CLASS, 'data-[state=open]:bg-hover data-[state=open]:[&>svg]:text-fg', className)}
    {...props}
  >
    {children}
    <span aria-hidden="true" className="-mr-0.5 ml-auto pl-3 text-fg-subtle">
      <ChevronRight className="h-3.5 w-3.5" />
    </span>
  </ContextMenuPrimitive.SubTrigger>
))
ContextMenuSubTrigger.displayName = ContextMenuPrimitive.SubTrigger.displayName

export const ContextMenuSubContent = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.SubContent>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.SubContent>
>(({ className, ...props }, ref) => (
  <ContextMenuPrimitive.SubContent
    ref={ref}
    // Clear of the menu it opens from by 2px, with its first row level with the row that opened it.
    sideOffset={8}
    alignOffset={-6}
    collisionPadding={EDGE}
    className={cn(CONTENT_CLASS, className)}
    {...props}
  />
))
ContextMenuSubContent.displayName = ContextMenuPrimitive.SubContent.displayName

export const ContextMenuContent = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Content>
>(({ className, ...props }, ref) => (
  <ContextMenuPrimitive.Portal>
    <ContextMenuPrimitive.Content
      ref={ref}
      collisionPadding={EDGE}
      className={cn(CONTENT_CLASS, className)}
      {...props}
    />
  </ContextMenuPrimitive.Portal>
))
ContextMenuContent.displayName = ContextMenuPrimitive.Content.displayName

/** `destructive` is quiet like any other row until it is pointed at, then red. */
export const ContextMenuItem = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Item> & { destructive?: boolean }
>(({ className, destructive = false, ...props }, ref) => (
  <ContextMenuPrimitive.Item
    ref={ref}
    className={cn(
      ROW_CLASS,
      destructive
        ? 'data-[highlighted]:bg-danger/10 data-[highlighted]:text-danger data-[highlighted]:[&>svg]:text-danger'
        : HIGHLIGHT_CLASS,
      className
    )}
    {...props}
  />
))
ContextMenuItem.displayName = ContextMenuPrimitive.Item.displayName

/** What a row says at its end: a key, or when a snoozed thread comes back. */
export function ContextMenuHint({ children }: { children: React.ReactNode }): JSX.Element {
  return <span className="ml-auto pl-5 text-xs tabular-nums text-fg-subtle">{children}</span>
}

export function ContextMenuSeparator({ className }: { className?: string }) {
  return <ContextMenuPrimitive.Separator className={cn(MENU_SEPARATOR_CLASS, 'before:inset-x-[9px]', className)} />
}
