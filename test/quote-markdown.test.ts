import { describe, expect, it } from 'vitest'
import { isMarkdownQuote, quoteLine, quotePreview } from '../src/renderer/lib/quote-markdown'

describe('telling a Markdown quote from plain text', () => {
  it.each([
    '**Summary:** done',
    'Run `npm test` first.',
    '- one with `code`\n- two',
    '## Findings\nNone.',
    'See [the docs](https://example.com/a).',
    '```ts\nconst a = 1\n```',
    '| a | b |\n| --- | --- |\n| 1 | 2 |',
  ])('%j is Markdown', (text) => expect(isMarkdownQuote(text)).toBe(true))

  it.each([
    'The token is checked twice.',
    'def __init__(self, *args, **kwargs):\n    super().__init__(*args, **kwargs)',
    'src/**/*.ts and **/*.js\nlib/**/a/**/b',
    '2 ** 8 ** 2',
    '# a comment\nmake build',
    "error[E0425]: cannot find value `foo` in this scope\n --> src/main.rs:2:5\n  |\n2 |     foo",
    'total 4\n-rw-r--r-- 1 me me 12 a.txt\n---\ndone',
    '/** A comment. */\nconst a = b * c * d',
    '<img src=x onerror=alert(1)>',
  ])('%j is not', (text) => expect(isMarkdownQuote(text)).toBe(false))

  it('stays quick on a long text made to be slow', () => {
    const started = performance.now()
    for (const part of ['**a ', '[', '`', '| --- ', '-', '*a ', ' ', '![a](']) {
      const text = part.repeat(100_000 / part.length)
      isMarkdownQuote(text)
      quotePreview(text)
    }
    expect(performance.now() - started).toBeLessThan(1500)
  })
})

describe('the first words of a Markdown quote', () => {
  it('drops the marks and keeps bold and code', () => {
    expect(quotePreview('**Conversation summary:**\n\n- Ran `sleep 5` *twice*\n- Wrote [a file](https://example.com)')).toEqual([
      { text: 'Conversation summary:', style: 'strong' }, { text: ' ' },
      { text: 'Ran ' }, { text: 'sleep 5', style: 'code' }, { text: ' ' }, { text: 'twice', style: 'em' }, { text: ' · ' },
      { text: 'Wrote ' }, { text: 'a file' },
    ])
  })

  it('is one line for a folded card, and leaves plain text as it is', () => {
    expect(quoteLine('## Plan\n1. First\n2. Then `x`\n\n```sh\nnpm test\n```')).toBe('Plan · First · Then x npm test')
    expect(quoteLine('__init__.py  is\nhere')).toBe('__init__.py is here')
  })
})
