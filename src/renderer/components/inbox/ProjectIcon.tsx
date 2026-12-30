import type { CSSProperties } from 'react'
import type { InboxFolderColor, InboxFolderIcon, InboxFolderSymbol } from '@shared/types'
import { inboxFolderColorHex, inboxFolderHue, inboxFolderInitials } from '@shared/inbox-folder-icons'
import { PIXEL_ICONS, PIXEL_ICON_SIZE, pixelIconLayers } from '@/lib/pixel-icons'
import { cn } from '@/lib/utils'

const SIZES = {
  /** Next to a thread's folder line in the sidebar. */
  sm: { box: 'h-3 w-3', tile: '0.75rem', emoji: 'text-[10px]', mark: 'h-3.5 min-w-3.5 text-[7.5px]' },
  /** In front of a thread's title, which is 13px text. */
  title: { box: 'h-3.5 w-3.5', tile: '0.875rem', emoji: 'text-[12px]', mark: 'h-3.5 min-w-3.5 text-[7.5px]' },
  md: { box: 'h-4 w-4', tile: '1rem', emoji: 'text-[13px]', mark: 'h-4 min-w-4 text-[8.5px]' },
  lg: { box: 'h-5 w-5', tile: '1.25rem', emoji: 'text-[16px]', mark: 'h-5 min-w-5 text-[10px]' },
} as const

/**
 * How a monogram is coloured: a chosen tint as it is, or, left automatic, a hue taken from the project's name and
 * drawn like the model providers' marks (`.project-mark` in index.css adjusts it for the light themes).
 */
function monogramStyle(icon: Extract<InboxFolderIcon, { kind: 'monogram' }>, name: string): CSSProperties {
  const hex = inboxFolderColorHex(icon.color)
  return hex
    ? ({ '--project-mark-color': hex } as CSSProperties)
    : ({ '--project-mark-hue': inboxFolderHue(name) } as CSSProperties)
}

/**
 * The color of the ground a picture stands on: a chosen one, or the picture's own. The plain folder of a project that
 * chose none takes a hue from the project's name, so that two such projects still tell apart; with no project at all
 * it is gray.
 */
function groundColor(id: InboxFolderSymbol | undefined, color: InboxFolderColor | undefined, name: string): string {
  if (color) return inboxFolderColorHex(color)!
  if (id) return `oklch(0.6 0.16 ${PIXEL_ICONS[id].hue})`
  return name ? `oklch(0.6 0.16 ${inboxFolderHue(name)})` : 'oklch(0.6 0.02 260)'
}

/** One of MDE's own pictures: pixel art on a small lit tile (`.project-tile` in index.css). */
export function PixelIcon({ id, color, name = '', size = 'md', className, testId }: {
  /** None is the plain folder. */
  id?: InboxFolderSymbol
  color?: InboxFolderColor
  name?: string
  size?: keyof typeof SIZES | 'pick'
  className?: string
  testId?: string
}): JSX.Element {
  return (
    <span
      aria-hidden="true"
      data-testid={testId}
      data-icon={id ?? 'folder'}
      className={cn('project-tile', className)}
      style={{ '--tile': groundColor(id, color, name), '--tile-size': size === 'pick' ? '1.75rem' : SIZES[size].tile } as CSSProperties}
    >
      <svg viewBox={`0 0 ${PIXEL_ICON_SIZE} ${PIXEL_ICON_SIZE}`} shapeRendering="crispEdges">
        {pixelIconLayers(id ?? 'folder').map((layer) => <path key={layer.color} fill={layer.color} d={layer.d} />)}
      </svg>
    </span>
  )
}

/**
 * A project's picture: one of MDE's own, an emoji, a lettered monogram, or the plain folder when it has
 * none. It is decoration, so it is hidden from assistive technology; the project's name is always beside it.
 */
export function ProjectIcon({
  icon,
  name = '',
  size = 'sm',
  className,
  testId = 'project-icon',
}: {
  icon?: InboxFolderIcon
  /** The project's name, which an automatic monogram takes its letters and hue from. */
  name?: string
  size?: keyof typeof SIZES
  className?: string
  /** Where the picture is used, for tests and tools that need to tell two of them in a row apart. */
  testId?: string
}): JSX.Element {
  const dimensions = SIZES[size]
  if (icon?.kind === 'monogram') {
    return (
      <span
        aria-hidden="true"
        data-testid={testId}
        data-icon="monogram"
        data-tinted={icon.color ? 'true' : undefined}
        className={cn('project-mark', dimensions.mark, className)}
        style={monogramStyle(icon, name)}
      >
        {icon.text ?? inboxFolderInitials(name)}
      </span>
    )
  }
  if (icon?.kind === 'emoji') {
    return (
      <span
        aria-hidden="true"
        data-testid={testId}
        data-icon="emoji"
        className={cn('inline-flex shrink-0 items-center justify-center leading-none', dimensions.box, dimensions.emoji, className)}
      >
        {icon.emoji}
      </span>
    )
  }
  return <PixelIcon id={icon?.id} color={icon?.color} name={name} size={size} className={className} testId={testId} />
}
