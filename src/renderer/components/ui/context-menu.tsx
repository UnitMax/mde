import * as React from 'react'
import * as ContextMenuPrimitive from '@radix-ui/react-context-menu'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { MENU_SEPARATOR_CLASS } from './menu-separator'
import { MENU_SHIELDED_CLASS, MenuShield, useContentRef } from './menu-shield'
import {
  MENU_DESTRUCTIVE_CLASS,
  MENU_EDGE,
  MENU_HINT_CLASS,
  MENU_PADDING_CLASS,
  MENU_ROW_CLASS,
  MENU_SURFACE_CLASS,
} from './menu-style'

// A right-click menu's labels are short, so they stay on one line and the menu is as wide as they need.
const ROW_CLASS = cn(MENU_ROW_CLASS, 'whitespace-nowrap')
const CONTENT_CLASS = cn(MENU_SURFACE_CLASS, MENU_PADDING_CLASS, 'min-w-[11rem]')

export const ContextMenu = ContextMenuPrimitive.Root
export const ContextMenuTrigger = ContextMenuPrimitive.Trigger
export const ContextMenuSub = ContextMenuPrimitive.Sub

export const ContextMenuSubTrigger = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.SubTrigger>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.SubTrigger>
>(({ className, children, ...props }, ref) => (
  <ContextMenuPrimitive.SubTrigger
    ref={ref}
    className={cn(ROW_CLASS, className)}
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
    collisionPadding={MENU_EDGE}
    className={cn(CONTENT_CLASS, className)}
    {...props}
  />
))
ContextMenuSubContent.displayName = ContextMenuPrimitive.SubContent.displayName

export const ContextMenuContent = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Content>
>(({ className, children, ...props }, ref) => {
  const [content, setContent] = useContentRef(ref)
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        ref={setContent}
        collisionPadding={MENU_EDGE}
        className={cn(CONTENT_CLASS, MENU_SHIELDED_CLASS, className)}
        {...props}
      >
        <MenuShield content={content} />
        {children}
      </ContextMenuPrimitive.Content>
    </ContextMenuPrimitive.Portal>
  )
})
ContextMenuContent.displayName = ContextMenuPrimitive.Content.displayName

/** `destructive` is quiet like any other row until it is pointed at, then red. */
export const ContextMenuItem = React.forwardRef<
  React.ElementRef<typeof ContextMenuPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Item> & { destructive?: boolean }
>(({ className, destructive = false, ...props }, ref) => (
  <ContextMenuPrimitive.Item
    ref={ref}
    className={cn(ROW_CLASS, destructive && MENU_DESTRUCTIVE_CLASS, className)}
    {...props}
  />
))
ContextMenuItem.displayName = ContextMenuPrimitive.Item.displayName

/** What a row says at its end: a key, or when a snoozed thread comes back. */
export function ContextMenuHint({ children }: { children: React.ReactNode }): JSX.Element {
  return <span className={MENU_HINT_CLASS}>{children}</span>
}

export function ContextMenuSeparator({ className }: { className?: string }) {
  return <ContextMenuPrimitive.Separator className={cn(MENU_SEPARATOR_CLASS, className)} />
}
