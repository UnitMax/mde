import * as React from 'react'
import * as SelectPrimitive from '@radix-ui/react-select'
import { Check, ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import { MENU_SHIELDED_CLASS, MenuShield, useContentRef } from './menu-shield'
import {
  MENU_CHECK_CLASS,
  MENU_CHECKED_ROW_CLASS,
  MENU_EDGE,
  MENU_LABEL_CLASS,
  MENU_PADDING_CLASS,
  MENU_ROW_CLASS,
  MENU_SURFACE_CLASS,
} from './menu-style'

export const Select = SelectPrimitive.Root
export const SelectGroup = SelectPrimitive.Group
/**
 * Sized to shrink, not to overflow: the trigger is a fixed-width flex row, and
 * a value wider than it would otherwise spill over whatever sits to its right.
 */
export const SelectValue = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Value>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Value>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Value
    ref={ref}
    className={cn('min-w-0 flex-1 truncate text-left', className)}
    {...props}
  />
))
SelectValue.displayName = SelectPrimitive.Value.displayName

export const SelectTrigger = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger>
>(({ className, children, ...props }, ref) => (
  <SelectPrimitive.Trigger
    ref={ref}
    className={cn(
      'flex h-8 w-full items-center justify-between gap-2 overflow-hidden rounded border border-line-strong bg-bg',
      'px-2.5 text-[13px] text-fg focus:border-accent focus:outline-none',
      'disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder]:text-fg-subtle',
      className
    )}
    {...props}
  >
    {children}
    <SelectPrimitive.Icon asChild>
      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
    </SelectPrimitive.Icon>
  </SelectPrimitive.Trigger>
))
SelectTrigger.displayName = SelectPrimitive.Trigger.displayName

export const SelectContent = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Content>
>(({ className, children, position = 'popper', ...props }, ref) => {
  const [content, setContent] = useContentRef(ref)
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        ref={setContent}
        position={position}
        collisionPadding={MENU_EDGE}
        className={cn(
          MENU_SURFACE_CLASS,
          MENU_SHIELDED_CLASS,
          'max-h-72 min-w-[8rem]',
          // As wide as its field, or wider when a choice needs it.
          position === 'popper' && 'min-w-[var(--radix-select-trigger-width)] max-w-[var(--radix-select-content-available-width)] translate-y-1',
          className
        )}
        {...props}
      >
        <MenuShield content={content} />
        <SelectPrimitive.Viewport className={MENU_PADDING_CLASS}>{children}</SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
})
SelectContent.displayName = SelectPrimitive.Content.displayName

export const SelectItem = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Item>
>(({ className, children, ...props }, ref) => (
  <SelectPrimitive.Item
    ref={ref}
    className={cn(MENU_ROW_CLASS, MENU_CHECKED_ROW_CLASS, className)}
    {...props}
  >
    <span className={MENU_CHECK_CLASS}>
      <SelectPrimitive.ItemIndicator>
        <Check className="h-3.5 w-3.5 text-accent" />
      </SelectPrimitive.ItemIndicator>
    </span>
    <SelectPrimitive.ItemText className="min-w-0 flex-1">{children}</SelectPrimitive.ItemText>
  </SelectPrimitive.Item>
))
SelectItem.displayName = SelectPrimitive.Item.displayName

export const SelectLabel = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Label>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Label
    ref={ref}
    className={cn(MENU_LABEL_CLASS, className)}
    {...props}
  />
))
SelectLabel.displayName = SelectPrimitive.Label.displayName
