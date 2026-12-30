import { describe, expect, it } from 'vitest'
import { messageMarkdown } from '../src/renderer/lib/chat-menu'
import { quoteLines, splitQuotes } from '../src/renderer/lib/chat-quote'
import { promptLabel } from '../src/renderer/lib/chat-timeline'
import { fileMentionTokens } from '../src/shared/file-mentions'
import {
  isFixedWidthPaste, isLongPaste, maskPastedTexts, pastedTexts, pastedTextToken, pasteName, pasteSize, withoutPasteTags, withPasteNames,
} from '../src/shared/pasted-text'
import { sideChatTitle } from '../src/shared/side-chats'
import { skillMentions } from '../src/shared/skills'

describe('Pasted text in a message', () => {
  it('is found with its place, whatever it holds', () => {
    const inner = pastedTextToken('inner')
    const content = `a ${inner} b`
    const text = `See ${pastedTextToken(content)} and ${pastedTextToken('')}.`
    const [first, second] = pastedTexts(text)
    expect([first!.content, second!.content]).toEqual([content, ''])
    expect(text.slice(first!.start, first!.end)).toBe(pastedTextToken(content))
    expect(pastedTexts('<pasted-text>\nnever closed')).toEqual([])
  })

  it('counts as long from 12 lines or 1,500 characters', () => {
    expect(isLongPaste('x\n'.repeat(11))).toBe(false)
    expect(isLongPaste('x\n'.repeat(11) + 'x')).toBe(true)
    expect(isLongPaste('x'.repeat(1499))).toBe(false)
    expect(isLongPaste('x'.repeat(1500))).toBe(true)
  })

  it('is named after its first line that says something', () => {
    expect(pasteName('\n```ts\n> npm run  build\nmore')).toBe('npm run build')
    expect(pasteName('{\n[\n')).toBe('Pasted text')
    expect(pasteName('w'.repeat(90))).toHaveLength(60)
    expect(pasteSize('a\nb\n')).toBe('2 lines')
    expect(pasteSize('x'.repeat(1500))).toBe('1,500 characters')
  })

  it('tells code and logs from prose', () => {
    expect(isFixedWidthPaste('function a() {\n  return b[0]\n}')).toBe(true)
    expect(isFixedWidthPaste('out/main/index.js        1,204.18 kB\nout/a.js          4 kB')).toBe(true)
    expect(isFixedWidthPaste('  • retry 1  gyp exited with code 1\n  • retry 2  gyp exited with code 1')).toBe(true)
    expect(isFixedWidthPaste('One sentence.  And two spaces.')).toBe(false)
    expect(isFixedWidthPaste('Lorem ipsum dolor sit amet, consectetur.\n\nUt enim ad minim veniam.\n- one\n  - two')).toBe(false)
  })

  it('invokes no skill, names no file and quotes nothing', () => {
    const text = `Run $demo on @a.ts ${pastedTextToken('> $other @b.ts\n> quoted')} $last`
    expect(maskPastedTexts(text)).toHaveLength(text.length)
    expect(skillMentions(text, ['demo', 'other', 'last']).map((skill) => skill.text)).toEqual(['$demo', '$last'])
    expect(fileMentionTokens(text).map((file) => file.path)).toEqual(['a.ts'])
    expect(quoteLines(text)).toEqual([])
    expect(splitQuotes(text)).toEqual([{ kind: 'text', text }])
    expect(splitQuotes(`> q\n\n${text}`)).toEqual([{ kind: 'quote', text: 'q' }, { kind: 'text', text }])
  })

  it('shows no tags in titles or copies', () => {
    const text = `See ${pastedTextToken('npm run build\nfailed')}, why?`
    const message = { kind: 'user' as const, id: 'msg_1', text, time: 1 }
    expect(withPasteNames(text)).toBe('See [npm run build], why?')
    expect(promptLabel(message)).toBe('See [npm run build], why?')
    expect(sideChatTitle(text)).toBe('See [npm run build], why?')
    expect(withoutPasteTags(text)).toBe('See npm run build\nfailed, why?')
    expect(messageMarkdown(message)).toBe('See npm run build\nfailed, why?')
  })
})
