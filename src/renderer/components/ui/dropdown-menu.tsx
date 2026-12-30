import * as React from 'react'
import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu'
import { Check, ChevronRight } from 'lucide-react'
import { quietCloseFocus } from '@/lib/input-modality'
import { cn } from '@/lib/utils'
import { MENU_SEPARATOR_CLASS } from './menu-separator'
import { MENU_SHIELDED_CLASS, MenuShield, useContentRef } from './menu-shield'
import {
  MENU_CHECK_CLASS,
  MENU_CHECKED_ROW_CLASS,
  MENU_DESTRUCTIVE_CLASS,
  MENU_EDGE,
  MENU_HINT_CLASS,
  MENU_LABEL_CLASS,
  MENU_PADDING_CLASS,
  MENU_ROW_CLASS,
  MENU_SURFACE_CLASS,
  MENU_TALL_ROW_CLASS,
} from './menu-style'

/** Whether the menu keeps the rest of the window from being used while it is open. */
const ModalContext = React.createContext(true)

export function DropdownMenu({ modal = true, ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Root>): JSX.Element {
  return (
    <ModalContext.Provider value={modal}>
      <DropdownMenuPrimitive.Root modal={modal} {...props} />
    </ModalContext.Provider>
  )
}
export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger

export const DropdownMenuContent = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content>
>(({ className, sideOffset = 4, children, ...props }, ref) => {
  const modal = React.useContext(ModalContext)
  const [content, setContent] = useContentRef(ref)
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        ref={setContent}
        sideOffset={sideOffset}
        // A menu closed with the mouse must not leave the focus ring on its button (see quietCloseFocus); a menu can still say otherwise.
        onCloseAutoFocus={quietCloseFocus}
        collisionPadding={MENU_EDGE}
        className={cn(MENU_SURFACE_CLASS, MENU_PADDING_CLASS, 'min-w-[11rem]', modal && MENU_SHIELDED_CLASS, className)}
        {...props}
      >
        {modal && <MenuShield content={content} />}
        {children}
      </DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  )
})
DropdownMenuContent.displayName = DropdownMenuPrimitive.Content.displayName

/** `tall` is for a row with a second line; `destructive` turns red when it is pointed at. */
export const DropdownMenuItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item> & { destructive?: boolean; tall?: boolean }
>(({ className, destructive = false, tall = false, ...props }, ref) => (
  <DropdownMenuPrimitive.Item
    ref={ref}
    className={cn(MENU_ROW_CLASS, destructive && MENU_DESTRUCTIVE_CLASS, tall && MENU_TALL_ROW_CLASS, className)}
    {...props}
  />
))
DropdownMenuItem.displayName = DropdownMenuPrimitive.Item.displayName

export const DropdownMenuSub = DropdownMenuPrimitive.Sub

export const DropdownMenuSubTrigger = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.SubTrigger>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubTrigger>
>(({ className, children, ...props }, ref) => (
  <DropdownMenuPrimitive.SubTrigger ref={ref} className={cn(MENU_ROW_CLASS, className)} {...props}>
    {children}
    <ChevronRight aria-hidden className="ml-auto" />
  </DropdownMenuPrimitive.SubTrigger>
))
DropdownMenuSubTrigger.displayName = DropdownMenuPrimitive.SubTrigger.displayName

export const DropdownMenuSubContent = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.SubContent>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubContent>
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.Portal>
    <DropdownMenuPrimitive.SubContent
      ref={ref}
      // As a right-click menu's: clear of the menu it opens from, with its first row level with the row that opened it.
      sideOffset={8}
      alignOffset={-6}
      collisionPadding={MENU_EDGE}
      className={cn(MENU_SURFACE_CLASS, MENU_PADDING_CLASS, 'min-w-[11rem] max-w-[var(--radix-dropdown-menu-content-available-width)]', className)}
      {...props}
    />
  </DropdownMenuPrimitive.Portal>
))
DropdownMenuSubContent.displayName = DropdownMenuPrimitive.SubContent.displayName

/** What a row says at its end: a key, a time, a count. */
export function DropdownMenuHint({ children, className }: { children: React.ReactNode; className?: string }): JSX.Element {
  return <span className={cn(MENU_HINT_CLASS, className)}>{children}</span>
}

export function DropdownMenuSeparator({ className }: { className?: string }): JSX.Element {
  return <DropdownMenuPrimitive.Separator className={cn(MENU_SEPARATOR_CLASS, className)} />
}

export const DropdownMenuCheckboxItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.CheckboxItem>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.CheckboxItem>
>(({ className, children, ...props }, ref) => (
  <DropdownMenuPrimitive.CheckboxItem
    ref={ref}
    className={cn(MENU_ROW_CLASS, MENU_CHECKED_ROW_CLASS, MENU_TALL_ROW_CLASS, className)}
    {...props}
  >
    <span className={cn(MENU_CHECK_CLASS, 'top-1.5')}>
      <DropdownMenuPrimitive.ItemIndicator>
        <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
      </DropdownMenuPrimitive.ItemIndicator>
    </span>
    {children}
  </DropdownMenuPrimitive.CheckboxItem>
))
DropdownMenuCheckboxItem.displayName = DropdownMenuPrimitive.CheckboxItem.displayName

export const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup

/** One choice of several, with the check where the checkbox items have it. */
export const DropdownMenuRadioItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.RadioItem>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.RadioItem> & { tall?: boolean }
>(({ className, children, tall = false, ...props }, ref) => (
  <DropdownMenuPrimitive.RadioItem
    ref={ref}
    className={cn(MENU_ROW_CLASS, MENU_CHECKED_ROW_CLASS, tall && MENU_TALL_ROW_CLASS, className)}
    {...props}
  >
    <span className={cn(MENU_CHECK_CLASS, tall && 'top-1.5')}>
      <DropdownMenuPrimitive.ItemIndicator>
        <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
      </DropdownMenuPrimitive.ItemIndicator>
    </span>
    {children}
  </DropdownMenuPrimitive.RadioItem>
))
DropdownMenuRadioItem.displayName = DropdownMenuPrimitive.RadioItem.displayName

/**
 * A menu row that is an on/off switch. It is a checkbox item, so it is announced as a menu item that is checked or
 * not, and the arrow keys, Space and Enter work as in any menu; the switch drawn on the right is decoration. Choosing
 * it does not close the menu, so several rows can be switched in a row. `trailing` replaces the switch, e.g. by a
 * spinner while the change is made.
 */
export const DropdownMenuSwitchItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.CheckboxItem>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.CheckboxItem> & { trailing?: React.ReactNode; tall?: boolean }
>(({ className, children, checked, onSelect, trailing, tall = false, ...props }, ref) => (
  <DropdownMenuPrimitive.CheckboxItem
    ref={ref}
    checked={checked}
    onSelect={(event) => {
      event.preventDefault()
      onSelect?.(event)
    }}
    className={cn(MENU_ROW_CLASS, tall && MENU_TALL_ROW_CLASS, className)}
    {...props}
  >
    {children}
    {trailing ?? (
      <span
        aria-hidden="true"
        className={cn('relative h-4 w-7 shrink-0 rounded-full transition-colors', tall && 'mt-0.5', checked === true ? 'bg-accent' : 'bg-line-strong')}
      >
        <span
          className={cn(
            'absolute left-0.5 top-0.5 h-3 w-3 rounded-full bg-white shadow-sm transition-transform motion-reduce:transition-none',
            checked === true && 'translate-x-3'
          )}
        />
      </span>
    )}
  </DropdownMenuPrimitive.CheckboxItem>
))
DropdownMenuSwitchItem.displayName = 'DropdownMenuSwitchItem'

export const DropdownMenuLabel = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Label>
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.Label
    ref={ref}
    className={cn(MENU_LABEL_CLASS, className)}
    {...props}
  />
))
DropdownMenuLabel.displayName = DropdownMenuPrimitive.Label.displayName
