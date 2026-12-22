import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { createContentComponent, type Editor } from '@tiptap/react'

/*
 * RELIES ON TIPTAP INTERNALS (@tiptap/react and @tiptap/core 3.30.5). Look here first when, after a Tiptap upgrade,
 * chat replies or their code blocks come up empty, twice, without their buttons, or not at all.
 *
 * This takes the place of Tiptap's `EditorContent` for the read-only replies in a chat. `EditorContent` builds every
 * reply's HTML three times:
 *  1. When the editor is made. React node views (our code blocks and pictures) are drawn into `editor.contentComponent`,
 *     which is not there yet, so `ReactNodeViewRenderer` puts empty elements in their place.
 *  2. When it mounts: it sets `contentComponent` and calls `editor.createNodeViews()`. New node views make ProseMirror
 *     throw its document away and draw it again (`updateStateInner`, `redraw`). By then the reply is in the page, where
 *     setting `contenteditable` alone costs Chromium 1 to 2 ms a reply.
 *  3. When it unmounts: it sets `nodeViews: {}`, which draws the whole reply once more, only to throw it away.
 * With a screen of replies that was a good part of the time it took to open or leave a chat.
 *
 * Here `contentComponent` is there before the editor makes its view, so the first drawing is the right one and the only
 * one. What that depends on, none of it documented by Tiptap:
 *  - `onBeforeCreate` runs in the editor's constructor before `createView`.
 *  - `createView` gives the view its node views right away, and they look for `editor.contentComponent` at that moment.
 *  - `createContentComponent()` returns `subscribe` and `getSnapshot`, and the snapshot holds a React portal for each
 *    node view, by ID (what Tiptap's own `Portals`, which it does not export, draws).
 *  - While `editor.isEditorContentInitialized` is not set, a node view waits for a microtask before it is drawn; once
 *    set, it is drawn with `flushSync`. So it must not be set while React renders, which is when the editor is made.
 *  - `useEditor` destroys the editor itself a moment after its component is gone.
 *
 * test/chat-editor-content-ui.test.ts fails when one of these stops being true. To do without all this, use Tiptap's
 * `<EditorContent editor={editor} />` in ChatMarkdown and drop `onBeforeCreate` there: slower, but nothing else changes.
 */

type ContentComponent = ReturnType<typeof createContentComponent>
/** The two fields Tiptap's React package adds to an editor; its own type for them is not exported. */
type ReactEditor = Editor & { contentComponent?: ContentComponent | null; isEditorContentInitialized?: boolean }

/** `onBeforeCreate` for an editor shown with `ChatEditorContent`; see the note at the top. */
export function prepareChatEditor({ editor }: { editor: Editor }): void {
  (editor as ReactEditor).contentComponent = createContentComponent()
}

/** The React node views of an editor, each a portal into its place in the reply. */
function NodeViews({ content }: { content: ContentComponent }): JSX.Element {
  const portals = useSyncExternalStore(content.subscribe, content.getSnapshot)
  return <>{Object.values(portals)}</>
}

/** Shows a read-only editor that was made with `prepareChatEditor`. */
export function ChatEditorContent({ editor }: { editor: Editor }): JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const content = (editor as ReactEditor).contentComponent
  useLayoutEffect(() => {
    if (editor.isDestroyed) return undefined
    host.current?.append(editor.view.dom)
    ;(editor as ReactEditor).isEditorContentInitialized = true
    return () => { (editor as ReactEditor).isEditorContentInitialized = false }
  }, [editor])
  return (
    <>
      <div ref={host} />
      {content && <NodeViews content={content} />}
    </>
  )
}
