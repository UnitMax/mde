import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// A Windows checkout may turn line endings into CRLF; the rules are matched line by line.
const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const css = read('src/renderer/index.css')
const rule = (selector: string): string => {
  const match = new RegExp(`^  ${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`, 'm').exec(css)
  expect(match, `${selector} rule`).not.toBeNull()
  return match![1]!
}

describe('Inbox chat typography', () => {
  it('bundles Inter and puts it first in the sans stack', () => {
    expect(read('src/renderer/main.tsx')).toContain("import '@fontsource-variable/inter/wght.css'")
    expect(/--font-sans:\s*'Inter Variable',\s*'Segoe UI'/.test(css)).toBe(true)
    expect(JSON.parse(read('package.json')).dependencies['@fontsource-variable/inter']).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it('sets reply text at 14px and leaves the column width alone', () => {
    const markdown = read('src/renderer/components/inbox/ChatMarkdown.tsx')
    // The line height follows the size in one class string, or cn (tailwind-merge) drops it.
    expect(markdown).toContain("'text-[14px] leading-[1.65] text-[var(--chat-text)]'")
    expect(read('src/renderer/components/inbox/ChatMessageView.tsx')).toContain('text-[14px] leading-[1.65]')
    expect(read('src/renderer/components/inbox/ChatThreadView.tsx')).toContain('max-w-3xl')
  })

  it('draws inline code smaller, regular and in the code font', () => {
    const code = rule('.chat-markdown code,\n  .chat-markdown pre')
    expect(code).toContain('var(--inbox-code-font, var(--font-mono))')
    expect(code).toContain('font-size: 0.88em')
    expect(code).toContain('font-weight: 400')
  })

  it('keeps list items close and sizes headings apart', () => {
    expect(rule('.chat-markdown :is(li, li > div) > :is(p, ul, ol)')).toContain('margin: 0.2em 0')
    // In rem: 16px each, against the 14px words of a reply.
    const sizes = ['h1', 'h2', 'h3'].map((tag) => 16 * Number(/font-size: ([\d.]+)rem/.exec(rule(`.chat-markdown ${tag}`))![1]))
    expect(sizes[0]! > sizes[1]! && sizes[1]! > sizes[2]! && sizes[2]! > 14).toBe(true)
  })

  it('lines a task up with its checkbox', () => {
    expect(rule(".markdown-prose ul[data-type='taskList'] > li > label")).toContain('height: 1lh')
    expect(rule(".markdown-prose ul[data-type='taskList'] > li > div > :first-child")).toContain('margin-top: 0')
  })

  it('dims the words of a reply and brightens its headings and bold, leaving inline code in the text color', () => {
    expect(read('src/renderer/components/inbox/ChatMarkdown.tsx')).toContain('text-[var(--chat-text)]')
    expect(css).toContain('--chat-text: color-mix(in oklab, var(--color-fg) var(--chat-text-mix, 82%), var(--color-bg))')
    expect(rule('.chat-reply :is(h1, h2, h3, h4, h5, h6, strong)')).toContain('color: var(--chat-strong)')
    expect(css).not.toContain(':not(pre) > code')
    // A high-contrast theme keeps its words at full contrast.
    expect(css).toMatch(/:root\[data-theme\^='high-contrast'\] \{\s*--chat-text: var\(--color-fg\);/)
  })

  it('draws tables with hairlines only: no frame, no column lines, a quiet head', () => {
    const cells = rule('.chat-markdown th,\n  .chat-markdown td')
    expect(cells).toContain('border: 0;')
    expect(cells).toContain('border-bottom: 1px solid var(--color-line)')
    const head = rule('.chat-markdown th')
    expect(head).toContain('border-bottom-color: var(--color-line-strong)')
    expect(head).toContain('background-color: transparent')
    expect(head).toContain('color: var(--color-fg-muted)')
    expect(rule('.chat-markdown tr:last-child > td')).toContain('border-bottom: 0')
    expect(rule('.chat-markdown table')).toContain('font-variant-numeric: tabular-nums')
  })
})
