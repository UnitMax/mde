import type { InboxFolderColor, InboxFolderIcon, InboxFolderSymbol } from './types'

export interface InboxFolderSymbolOption {
  id: InboxFolderSymbol
  label: string
}

/**
 * MDE's own pictures, in the order the picker shows them. The renderer draws each one by its id
 * (`src/renderer/lib/pixel-icons.ts`).
 */
export const INBOX_FOLDER_SYMBOLS = [
  { id: 'folder', label: 'Folder' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'code', label: 'Code' },
  { id: 'database', label: 'Database' },
  { id: 'chip', label: 'Chip' },
  { id: 'cloud', label: 'Cloud' },
  { id: 'web', label: 'Globe' },
  { id: 'chart', label: 'Chart' },
  { id: 'floppy', label: 'Floppy' },
  { id: 'bug', label: 'Bug' },
  { id: 'bot', label: 'Robot' },
  { id: 'rocket', label: 'Rocket' },
  { id: 'planet', label: 'Planet' },
  { id: 'plane', label: 'Plane' },
  { id: 'car', label: 'Car' },
  { id: 'whale', label: 'Whale' },
  { id: 'crab', label: 'Crab' },
  { id: 'snake', label: 'Snake' },
  { id: 'cat', label: 'Cat' },
  { id: 'ghost', label: 'Ghost' },
  { id: 'invader', label: 'Invader' },
  { id: 'game', label: 'Gamepad' },
  { id: 'chest', label: 'Chest' },
  { id: 'coin', label: 'Coin' },
  { id: 'gem', label: 'Gem' },
  { id: 'lab', label: 'Potion' },
  { id: 'fire', label: 'Flame' },
  { id: 'mushroom', label: 'Mushroom' },
  { id: 'coffee', label: 'Coffee' },
  { id: 'book', label: 'Book' },
] as const satisfies readonly InboxFolderSymbolOption[]

export interface InboxFolderColorOption {
  id: InboxFolderColor
  label: string
  /** Middle tones, so a picture reads on the dark and the light themes alike. */
  hex: string
}

export const INBOX_FOLDER_COLORS = [
  { id: 'blue', label: 'Blue', hex: '#3b82f6' },
  { id: 'indigo', label: 'Indigo', hex: '#6366f1' },
  { id: 'violet', label: 'Violet', hex: '#8b5cf6' },
  { id: 'pink', label: 'Pink', hex: '#ec4899' },
  { id: 'red', label: 'Red', hex: '#ef4444' },
  { id: 'orange', label: 'Orange', hex: '#f97316' },
  { id: 'yellow', label: 'Yellow', hex: '#d49b0a' },
  { id: 'green', label: 'Green', hex: '#22a559' },
  { id: 'teal', label: 'Teal', hex: '#14a3a0' },
] as const satisfies readonly InboxFolderColorOption[]

/** The most characters of an emoji: a family or a flag with a skin tone is a handful of code points. */
export const INBOX_FOLDER_EMOJI_MAX_LENGTH = 32

export function isInboxFolderSymbol(value: unknown): value is InboxFolderSymbol {
  return INBOX_FOLDER_SYMBOLS.some((option) => option.id === value)
}

export function isInboxFolderColor(value: unknown): value is InboxFolderColor {
  return INBOX_FOLDER_COLORS.some((option) => option.id === value)
}

export function inboxFolderColorHex(color: InboxFolderColor | undefined): string | undefined {
  return INBOX_FOLDER_COLORS.find((option) => option.id === color)?.hex
}

/** The most letters a monogram holds; more would not fit the small square it is drawn in. */
export const INBOX_FOLDER_MONOGRAM_MAX_LENGTH = 3

/** Whether the text can be a monogram's own letters: one to three letters or digits, of any script. */
export function isInboxFolderMonogram(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false
  const chars = Array.from(value)
  return chars.length <= INBOX_FOLDER_MONOGRAM_MAX_LENGTH && chars.every((char) => /^[\p{L}\p{N}]$/u.test(char))
}

const isLower = (char: string): boolean => char !== char.toLocaleUpperCase() && char === char.toLocaleLowerCase()
const isUpper = (char: string): boolean => char !== char.toLocaleLowerCase() && char === char.toLocaleUpperCase()

/**
 * The letters a monogram takes from a project's name when none were set: the first letters of its first two words
 * ("my app" → "MA", "mde-website" → "MW"), the humps of a camel-cased name ("OpenCode" → "OC"), or else the first
 * two letters of the one word ("mde" → "MD"). Only letters and digits count; a name with none gives "?".
 */
export function inboxFolderInitials(name: string): string {
  const words = name.trim().split(/[\s./:_-]+/u)
    .map((part) => Array.from(part.replace(/[^\p{L}\p{N}]/gu, '')))
    .filter((chars) => chars.length > 0)
  const [first, second] = words
  if (!first) return '?'
  const head = first[0]!.toLocaleUpperCase()
  if (second) return head + second[0]!.toLocaleUpperCase()
  for (let at = 1; at < first.length; at++) {
    if (isLower(first[at - 1]!) && isUpper(first[at]!)) return head + first[at]
  }
  return (head + (first[1] ?? '').toLocaleUpperCase())
}

/** Hues an automatic monogram is drawn in, spread around the wheel so that neighbouring projects tell apart. */
const MONOGRAM_HUES = [255, 200, 160, 120, 75, 35, 0, 320, 285] as const

/** The hue of an automatic monogram: the same name always gets the same one, whatever its case or spacing. */
export function inboxFolderHue(name: string): number {
  let hash = 0
  for (const char of name.trim().toLocaleLowerCase()) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  return MONOGRAM_HUES[hash % MONOGRAM_HUES.length] ?? MONOGRAM_HUES[0]
}

const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/
const EMOJI_PART = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u

/**
 * Whether the text is exactly one emoji (a flag, a keycap or a joined family counts as one). It is only
 * ever drawn as text, so this keeps the field from holding a word or a pile of characters, not anything unsafe.
 */
export function isInboxFolderEmoji(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > INBOX_FOLDER_EMOJI_MAX_LENGTH) return false
  if (CONTROLS.test(value) || !EMOJI_PART.test(value)) return false
  let count = 0
  for (const _ of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)) {
    if (++count > 1) return false
  }
  return count === 1
}

/** A clean copy of a stored or received icon, or undefined when it is not a valid one. Extra fields are dropped. */
export function normalizeInboxFolderIcon(raw: unknown): InboxFolderIcon | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  if (record.kind === 'emoji') return isInboxFolderEmoji(record.emoji) ? { kind: 'emoji', emoji: record.emoji } : undefined
  if (record.kind === 'monogram') {
    if (record.text !== undefined && !isInboxFolderMonogram(record.text)) return undefined
    if (record.color !== undefined && !isInboxFolderColor(record.color)) return undefined
    return {
      kind: 'monogram',
      ...(record.text !== undefined ? { text: record.text as string } : {}),
      ...(record.color !== undefined ? { color: record.color as InboxFolderColor } : {}),
    }
  }
  if (record.kind !== 'symbol' || !isInboxFolderSymbol(record.id)) return undefined
  if (record.color !== undefined && !isInboxFolderColor(record.color)) return undefined
  return { kind: 'symbol', id: record.id, ...(record.color !== undefined ? { color: record.color as InboxFolderColor } : {}) }
}
