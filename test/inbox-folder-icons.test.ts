import { describe, expect, it } from 'vitest'
import {
  INBOX_FOLDER_COLORS,
  INBOX_FOLDER_EMOJI_MAX_LENGTH,
  INBOX_FOLDER_SYMBOLS,
  inboxFolderColorHex,
  inboxFolderHue,
  inboxFolderInitials,
  INBOX_FOLDER_MONOGRAM_MAX_LENGTH,
  isInboxFolderMonogram,
  isInboxFolderColor,
  isInboxFolderEmoji,
  isInboxFolderSymbol,
  normalizeInboxFolderIcon,
} from '../src/shared/inbox-folder-icons'

describe('inbox folder icons', () => {
  it('offers unique built-in icons and tints, each with a label and (for a tint) a hex colour', () => {
    expect(new Set(INBOX_FOLDER_SYMBOLS.map((option) => option.id)).size).toBe(INBOX_FOLDER_SYMBOLS.length)
    expect(new Set(INBOX_FOLDER_SYMBOLS.map((option) => option.label)).size).toBe(INBOX_FOLDER_SYMBOLS.length)
    expect(INBOX_FOLDER_SYMBOLS[0]).toEqual({ id: 'folder', label: 'Folder' })
    expect(new Set(INBOX_FOLDER_COLORS.map((option) => option.id)).size).toBe(INBOX_FOLDER_COLORS.length)
    for (const option of INBOX_FOLDER_COLORS) expect(option.hex).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('knows its own ids and nothing else', () => {
    expect(isInboxFolderSymbol('rocket')).toBe(true)
    expect(isInboxFolderSymbol('Rocket')).toBe(false)
    expect(isInboxFolderSymbol('constructor')).toBe(false)
    expect(isInboxFolderSymbol(undefined)).toBe(false)
    expect(isInboxFolderColor('teal')).toBe(true)
    expect(isInboxFolderColor('#14a3a0')).toBe(false)
    expect(inboxFolderColorHex('teal')).toBe('#14a3a0')
    expect(inboxFolderColorHex(undefined)).toBeUndefined()
  })

  it('takes exactly one emoji, however many characters it is made of', () => {
    for (const emoji of ['🚀', '📁', '🛠️', '❤️', '⭐', '👩‍💻', '👨‍👩‍👧‍👦', '👍🏽', '🇩🇪', '1️⃣', '🏴󠁧󠁢󠁥󠁮󠁧󠁿']) {
      expect(isInboxFolderEmoji(emoji), emoji).toBe(true)
    }
    for (const bad of ['', ' ', 'a', 'abc', '1', '🚀🚀', '🚀 ', ' 🚀', '🚀a', '🚀\n', '<b>', '\u0000', 7, null, undefined, {}]) {
      expect(isInboxFolderEmoji(bad), String(bad)).toBe(false)
    }
    expect(isInboxFolderEmoji('🚀'.repeat(INBOX_FOLDER_EMOJI_MAX_LENGTH))).toBe(false)
  })

  it('normalizes an icon to a clean copy, or to nothing', () => {
    expect(normalizeInboxFolderIcon({ kind: 'symbol', id: 'bug', color: 'red', extra: 1 })).toEqual({ kind: 'symbol', id: 'bug', color: 'red' })
    expect(normalizeInboxFolderIcon({ kind: 'symbol', id: 'bug' })).toEqual({ kind: 'symbol', id: 'bug' })
    expect(normalizeInboxFolderIcon({ kind: 'emoji', emoji: '🚀', extra: 1 })).toEqual({ kind: 'emoji', emoji: '🚀' })
    for (const bad of [undefined, null, 'bug', [], {}, { kind: 'symbol' }, { kind: 'symbol', id: 'x' }, { kind: 'symbol', id: 'wrench' }, { kind: 'symbol', id: 'bug', color: 'x' }, { kind: 'emoji', emoji: 'x' }, { kind: 'emoji' }, { kind: 'other' }]) {
      expect(normalizeInboxFolderIcon(bad)).toBeUndefined()
    }
  })

  it('takes a monogram\'s letters from the project name: two words, a camel-cased name, or one word', () => {
    expect(inboxFolderInitials('OpenCode')).toBe('OC')
    expect(inboxFolderInitials('my app')).toBe('MA')
    expect(inboxFolderInitials('mde-website')).toBe('MW')
    expect(inboxFolderInitials('mde')).toBe('MD')
    expect(inboxFolderInitials('x')).toBe('X')
    expect(inboxFolderInitials('  _docs.site ')).toBe('DS')
    expect(inboxFolderInitials('Ärger über')).toBe('ÄÜ')
    expect(inboxFolderInitials('2024 plans')).toBe('2P')
    expect(inboxFolderInitials('')).toBe('?')
    expect(inboxFolderInitials('—')).toBe('?')
  })

  it('gives the same name the same hue, whatever its case or spacing', () => {
    expect(inboxFolderHue('OpenCode')).toBe(inboxFolderHue('  opencode '))
    expect(new Set(['app', 'docs', 'mde', 'website', 'api', 'infra'].map(inboxFolderHue)).size).toBeGreaterThan(1)
  })

  it('takes one to three letters or digits as a monogram\'s own letters, of any script', () => {
    for (const text of ['A', 'OC', 'mde', 'Ä1', '日本', '42']) expect(isInboxFolderMonogram(text), text).toBe(true)
    for (const bad of ['', ' ', 'ABCD', 'A B', 'A-', '🚀', '<b>', 'a\n', 7, null, undefined]) expect(isInboxFolderMonogram(bad), String(bad)).toBe(false)
    expect(isInboxFolderMonogram('x'.repeat(INBOX_FOLDER_MONOGRAM_MAX_LENGTH + 1))).toBe(false)
  })

  it('normalizes a monogram with its letters and tint kept, either left out, and anything else dropped', () => {
    expect(normalizeInboxFolderIcon({ kind: 'monogram' })).toEqual({ kind: 'monogram' })
    expect(normalizeInboxFolderIcon({ kind: 'monogram', text: 'OC', color: 'teal', extra: 1 })).toEqual({ kind: 'monogram', text: 'OC', color: 'teal' })
    for (const bad of [{ kind: 'monogram', text: 'ABCD' }, { kind: 'monogram', text: '' }, { kind: 'monogram', color: '#fff' }, { kind: 'monogram', text: 7 }]) {
      expect(normalizeInboxFolderIcon(bad)).toBeUndefined()
    }
  })
})
