import { useRef, useState } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import { markdownExtensions } from '@/lib/markdown-extensions'

interface MarkdownEditorProps {
  defaultValue: string
  /** Called with the Markdown whenever the person changed it, not when the editor only tidied it up. */
  onChange: (markdown: string) => void
}

/** The description of a to-do, edited as it reads. It is as tall as its text. */
export function MarkdownEditor({ defaultValue, onChange }: MarkdownEditorProps): JSX.Element {
  const changed = useRef(onChange)
  changed.current = onChange
  /** The Markdown last reported. The editor adds an empty paragraph after a list by itself, which is no change. */
  const reported = useRef<string | null>(null)
  // Keep the editor instance in this child so state updates around it do not recreate it.
  const editor = useEditor(
    {
      extensions: markdownExtensions(),
      content: defaultValue,
      contentType: 'markdown',
      injectCSS: false,
      editorProps: { attributes: { 'aria-label': 'Description', 'data-testid': 'todo-description', class: 'markdown-prose' } },
      immediatelyRender: true,
      shouldRerenderOnTransaction: false,
      onUpdate: ({ editor: current }) => {
        setEmpty(current.isEmpty)
        const markdown = current.getMarkdown().trim()
        if (markdown === reported.current) return
        reported.current = markdown
        changed.current(markdown)
      },
    },
    [],
  )
  const [empty, setEmpty] = useState(() => editor.isEmpty)
  reported.current ??= editor.getMarkdown().trim()

  return (
    <div className="todo-description relative">
      <EditorContent editor={editor} />
      {empty && <span aria-hidden className="pointer-events-none absolute left-0 top-0 text-fg-subtle">Add a description</span>}
    </div>
  )
}
