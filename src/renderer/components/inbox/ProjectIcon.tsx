import {
  BookOpen,
  Bot,
  Boxes,
  Braces,
  Brush,
  Bug,
  Building2,
  Camera,
  ChartLine,
  Cloud,
  Code,
  Cog,
  Compass,
  Cpu,
  Database,
  FileText,
  Film,
  Flame,
  Folder,
  FolderGit2,
  FlaskConical,
  Gamepad2,
  GraduationCap,
  Hammer,
  Heart,
  House,
  Key,
  Layers,
  Leaf,
  Lightbulb,
  type LucideIcon,
  Mail,
  Map as MapIcon,
  MessageSquare,
  Monitor,
  Music,
  Network,
  Package,
  PenTool,
  Palette,
  Puzzle,
  Rocket,
  Server,
  Shield,
  Smartphone,
  Sparkles,
  Star,
  Store,
  Target,
  Terminal,
  TestTube,
  Trophy,
  Wrench,
  Zap,
  Globe,
  Briefcase,
} from 'lucide-react'
import type { CSSProperties } from 'react'
import type { InboxFolderIcon, InboxFolderSymbol } from '@shared/types'
import { inboxFolderColorHex, inboxFolderHue, inboxFolderInitials } from '@shared/inbox-folder-icons'
import { cn } from '@/lib/utils'

/** How each built-in picture is drawn. Typed over every id, so a picture cannot be added without its drawing. */
export const PROJECT_SYMBOLS: Record<InboxFolderSymbol, LucideIcon> = {
  folder: Folder,
  repository: FolderGit2,
  code: Code,
  terminal: Terminal,
  braces: Braces,
  bug: Bug,
  rocket: Rocket,
  web: Globe,
  server: Server,
  database: Database,
  cloud: Cloud,
  chip: Cpu,
  package: Package,
  boxes: Boxes,
  layers: Layers,
  wrench: Wrench,
  hammer: Hammer,
  gear: Cog,
  lab: FlaskConical,
  tests: TestTube,
  design: Palette,
  brush: Brush,
  pen: PenTool,
  document: FileText,
  book: BookOpen,
  learning: GraduationCap,
  work: Briefcase,
  company: Building2,
  shop: Store,
  mobile: Smartphone,
  desktop: Monitor,
  game: Gamepad2,
  music: Music,
  camera: Camera,
  video: Film,
  mail: Mail,
  chat: MessageSquare,
  bot: Bot,
  sparkles: Sparkles,
  lightning: Zap,
  fire: Flame,
  nature: Leaf,
  star: Star,
  heart: Heart,
  security: Shield,
  key: Key,
  compass: Compass,
  map: MapIcon,
  idea: Lightbulb,
  puzzle: Puzzle,
  target: Target,
  trophy: Trophy,
  chart: ChartLine,
  home: House,
  network: Network,
}

const SIZES = {
  /** Next to a thread's folder line in the sidebar. */
  sm: { box: 'h-3 w-3', emoji: 'text-[10px]', mark: 'h-3.5 min-w-3.5 text-[7.5px]' },
  /** In front of a thread's title, which is 13px text. */
  title: { box: 'h-3.5 w-3.5', emoji: 'text-[12px]', mark: 'h-3.5 min-w-3.5 text-[7.5px]' },
  md: { box: 'h-4 w-4', emoji: 'text-[13px]', mark: 'h-4 min-w-4 text-[8.5px]' },
  lg: { box: 'h-5 w-5', emoji: 'text-[16px]', mark: 'h-5 min-w-5 text-[10px]' },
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
 * A project's picture: a built-in one in its tint, an emoji, a lettered monogram, or the plain folder when it has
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
  const Picture = PROJECT_SYMBOLS[icon?.id ?? 'folder']
  const color = icon ? inboxFolderColorHex(icon.color) : undefined
  return (
    <Picture
      aria-hidden="true"
      data-testid={testId}
      data-icon={icon?.id ?? 'folder'}
      className={cn('shrink-0', dimensions.box, className)}
      {...(color ? { style: { color } } : {})}
    />
  )
}
