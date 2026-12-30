import { useState } from 'react'
import { Check, Eye, FilePen, GlobeLock, LoaderCircle, Shield, ShieldCheck, ShieldOff, ShieldQuestion, type LucideIcon } from 'lucide-react'
import {
  THREAD_PERMISSION_MODE_INFO,
  threadPermissionModeInfo,
  type ThreadPermissionMode,
} from '@shared/permission-modes'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { HoverChevron, useChipClass, useChipPlace, useComposerSize } from '@/components/inbox/composer-toolbar'
import { atLeast } from '@/lib/composer-size'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'

export const PERMISSION_MODE_ICONS: Record<ThreadPermissionMode, LucideIcon> = {
  default: Shield,
  'read-only': Eye,
  ask: ShieldQuestion,
  reviewed: ShieldCheck,
  'auto-edit': FilePen,
  full: ShieldOff,
  'full-web-asks': GlobeLock,
}

/** The modes that let the agent act without asking wear the warning colour, wherever their icon is shown. */
export function permissionModeTone(mode: ThreadPermissionMode): string | undefined {
  return mode === 'full' || mode === 'full-web-asks' ? 'text-warn' : undefined
}

/**
 * How much a thread's agent may do without asking, a chip in the line under the box. On the new-thread page it only picks;
 * in a thread it changes the running thread, which OpenCode applies at the agent's next step. The default mode is a
 * quiet shield, and any other mode shows its name.
 */
export function PermissionModePicker({
  value,
  onChange,
  running = false,
  disabled = false,
  unavailable,
  named = false,
  className,
}: {
  value: ThreadPermissionMode
  /** A promise that rejects keeps the menu open with the reason, and the mode as it was. */
  onChange: (mode: ThreadPermissionMode) => void | Promise<void>
  /** The agent is working: a change applies from its next step, which the menu says. */
  running?: boolean
  disabled?: boolean
  /** Modes that cannot be chosen here, with the reason the menu shows in their place. */
  unavailable?: Partial<Record<ThreadPermissionMode, string>>
  /** Say the mode in words even when it is the default one. */
  named?: boolean
  className?: string
}): JSX.Element {
  const size = useComposerSize()
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState<ThreadPermissionMode | null>(null)
  const [error, setError] = useState<string | null>(null)
  const active = threadPermissionModeInfo(value)
  const Icon = PERMISSION_MODE_ICONS[value]
  const tone = permissionModeTone(value)
  const place = useChipPlace()
  const chip = useChipClass()
  // Under a message box the default mode is only its shield: a word there means that something is not as usual, and a
  // mode in which nothing asks keeps its word at every width. A chip among named ones (`named`) always says its mode.
  const label = named || (value !== 'default' && (tone !== undefined || atLeast(size, 'narrow')))
  const description = `Permissions: ${active.label}. ${active.description}`

  const choose = (mode: ThreadPermissionMode): void => {
    if (mode === value) {
      setOpen(false)
      return
    }
    setError(null)
    const result = onChange(mode)
    if (!result) {
      setOpen(false)
      return
    }
    setSaving(mode)
    result.then(
      () => {
        setSaving(null)
        setOpen(false)
      },
      (reason: unknown) => {
        setSaving(null)
        setError(ipcErrorMessage(reason, 'the permission mode could not be changed.'))
      },
    )
  }

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setError(null)
      }}
    >
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          aria-label={description}
          title={description}
          data-testid="permission-mode-picker"
          data-mode={value}
          className={cn(chip, 'shrink-0', label ? (place === 'status' ? 'px-1.5' : 'px-2') : place === 'status' ? 'w-6 justify-center px-0' : 'w-7 justify-center px-0', value !== 'default' && 'text-fg', tone && cn(tone, 'hover:text-warn data-[state=open]:text-warn'), className)}
        >
          <Icon aria-hidden className={cn(place === 'status' ? 'h-3.5 w-3.5 shrink-0' : 'h-4 w-4 shrink-0', tone)} />
          {label && <span className="truncate">{active.label}</span>}
          {label && place !== 'status' && <HoverChevron />}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={8}
        className="w-72"
        data-testid="permission-mode-menu"
      >
        {THREAD_PERMISSION_MODE_INFO.map(({ id, label: name, description: line }) => {
          const ItemIcon = PERMISSION_MODE_ICONS[id]
          const blocked = unavailable?.[id]
          return (
            <DropdownMenuItem
              key={id}
              data-testid={`permission-mode-${id}`}
              disabled={saving !== null || (blocked !== undefined && id !== value)}
              // The menu stays open while a thread's change is on its way, so a refusal can be read where it was made.
              onSelect={(event) => {
                event.preventDefault()
                choose(id)
              }}
              tall
            >
              {saving === id
                ? <LoaderCircle aria-hidden className="mt-0.5 motion-safe:animate-spin" />
                : <ItemIcon aria-hidden className={cn('mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-muted', permissionModeTone(id))} />}
              <span className="min-w-0 flex-1">
                <span className="block">{name}</span>
                <span className="block text-[11px] leading-snug text-fg-subtle">{line}</span>
                {blocked && <span className="block text-[11px] leading-snug text-warn" data-testid={`permission-mode-${id}-unavailable`}>{blocked}</span>}
              </span>
              {id === value && <Check aria-hidden className="mt-0.5 text-accent" />}
            </DropdownMenuItem>
          )
        })}
        <DropdownMenuSeparator />
        <p className="px-[9px] pb-1 pt-0.5 text-[11px] leading-snug text-fg-muted">
          Things you allowed with Always still run without asking.
          {running && ' A change applies from the agent’s next step.'}
        </p>
        {error && (
          <p role="alert" data-testid="permission-mode-error" className="px-[9px] pb-1 text-[11px] leading-snug text-danger">
            {error}
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
