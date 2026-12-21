// @vitest-environment happy-dom

import { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it } from 'vitest'
import { markdownExtensions } from '../src/renderer/lib/markdown-extensions'

const editors: Editor[] = []

/** The Markdown as the To Do description editor opens it. */
function open(content: string): Editor {
  const editor = new Editor({ element: document.createElement('div'), extensions: markdownExtensions(), content, contentType: 'markdown' })
  editors.push(editor)
  return editor
}

const codes = (editor: Editor): Array<string | null> =>
  Array.from(editor.view.dom.querySelectorAll('li pre code')).map((code) => code.textContent)

afterEach(() => editors.splice(0).forEach((editor) => editor.destroy()))

describe('code in a list of a To Do description', () => {
  it.each([
    ['under a bullet in a numbered item', '1. One\n   - Bullet\n     ```js\n     a\n       b\n     ```\n\nAfter'],
    ['in a numbered item', '1. One\n\n   ```js\n   a\n     b\n   ```\n\nAfter'],
    ['under a nested bullet', '- One\n  - Two\n    ```js\n    a\n      b\n    ```\n\nAfter'],
  ])('is shown and kept as written when saved and opened again: %s', (_place, markdown) => {
    const first = open(markdown)
    expect(codes(first)).toEqual(['a\n  b'])
    const again = open(first.getMarkdown())
    expect(codes(again)).toEqual(['a\n  b'])
    expect(again.getText()).toContain('After')
  })
})
