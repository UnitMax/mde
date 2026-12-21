import { useEffect, useRef, useState } from 'react'
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { ChevronDown, WrapText } from 'lucide-react'
import { CopyButton, useFoldAnchor } from '@/components/inbox/chat-ui'
import { chatCodeHighlighting } from '@/lib/chat-code-highlight'
import { ChatCodeLine, CODE_LINE_MARK, foldsCode, languageLabel, lineCount, linedText } from '@/lib/chat-code-lines'
import { REVEAL_EVENT } from '@/lib/chat-find'
import { FencedCodeBlock } from '@/lib/fenced-code-block'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { MermaidCodeBlock } from '@/lib/mermaid-code-block'
import { cn } from '@/lib/utils'
import { useToasts } from '@/store/toasts'

const TOOL = 'h-6 w-6 rounded-md hover:bg-fg/10 [&_svg]:h-3.5 [&_svg]:w-3.5'

/** Whether a line of the code is too long for its block: it takes up more than one row, or runs out of it unwrapped. */
function hasLongLine(code: HTMLElement, lines: number): boolean {
  const pre = code.closest('pre')
  if (pre && pre.scrollWidth > pre.clientWidth) return true
  const row = parseFloat(getComputedStyle(code).lineHeight)
  return row > 0 && code.offsetHeight > (lines + 0.5) * row
}

/*
 * The language and the button's words are drawn by CSS from attributes: as text in the page, find, quotes and a
 * selection would take them for part of the reply.
 */
function ChatCodeBlockView({ node }: NodeViewProps): JSX.Element {
  const code = node.textContent
  const lines = lineCount(code)
  const language = lines > 1 ? languageLabel(node.attrs.language) : null
  const root = useRef<HTMLDivElement>(null)
  const [wrap, setWrap] = useState(true)
  const [canWrap, setCanWrap] = useState(false)
  // Code that grows while it is being written stays open; only what was long when it was first drawn starts folded.
  const [foldable] = useState(() => foldsCode(code))
  const [open, setOpen] = useState(false)
  const { headerRef, keepPlace } = useFoldAnchor<HTMLButtonElement>(open)

  // Find, and going to where a quote is from, open the block that holds the place (see `revealFolded`).
  useEffect(() => {
    const block = root.current
    if (!block || !foldable) return undefined
    const reveal = (): void => {
      // At once, since the caller measures where the place is next.
      block.removeAttribute('data-folded')
      setOpen(true)
    }
    block.addEventListener(REVEAL_EVENT, reveal)
    return () => block.removeEventListener(REVEAL_EVENT, reveal)
  }, [foldable])

  // The switch is offered only where it changes something, which is looked at when the buttons come up.
  const measure = (): void => {
    const element = root.current?.querySelector<HTMLElement>('pre code')
    if (element) setCanWrap(hasLongLine(element, lines))
  }
  const wrapLabel = wrap ? 'Do not wrap long lines' : 'Wrap long lines'
  const foldLabel = open ? 'Show less' : lines > 1 ? `Show all ${lines.toLocaleString('en-US')} lines` : 'Show all'

  return (
    <NodeViewWrapper>
      <div ref={root} data-folded={foldable && !open ? '' : undefined} onPointerEnter={measure} onFocus={measure}>
        <div className="chat-code-fold">
          <pre>
            <NodeViewContent<'code'>
              as="code"
              className={node.attrs.language ? `language-${node.attrs.language}` : undefined}
              style={{ whiteSpace: wrap ? 'pre-wrap' : 'pre' }}
            />
          </pre>
        </div>
        {foldable && (
          <button
            ref={headerRef}
            type="button"
            contentEditable={false}
            aria-expanded={open}
            aria-label={foldLabel}
            data-label={foldLabel}
            data-testid="chat-code-more"
            className="chat-code-more"
            onClick={() => {
              if (open) keepPlace()
              setOpen(!open)
            }}
          >
            <ChevronDown aria-hidden className={cn('h-3.5 w-3.5 transition-transform duration-150', open && 'rotate-180')} />
          </button>
        )}
        <div contentEditable={false} className="chat-code-tools" data-language={language ?? undefined}>
          {(canWrap || !wrap) && (
            <button
              type="button"
              aria-label={wrapLabel}
              title={wrapLabel}
              data-testid="chat-code-wrap"
              onClick={() => setWrap(!wrap)}
              className={cn(
                'flex items-center justify-center text-fg-subtle transition-colors hover:text-fg focus-visible:bg-hover focus-visible:outline-none',
                TOOL,
                wrap && 'text-accent hover:text-accent',
              )}
            >
              <WrapText aria-hidden />
            </button>
          )}
          <CopyButton
            text={code}
            label="Copy code"
            className={TOOL}
            onError={(error) => useToasts.getState().show({
              key: 'chat-code-copy-error',
              tone: 'danger',
              icon: 'error',
              label: 'Not copied',
              title: ipcErrorMessage(error, 'Could not copy the code block.'),
            })}
          />
        </div>
      </div>
    </NodeViewWrapper>
  )
}

/** Inbox code blocks wrap, fold when long, and have a copy control; Mermaid keeps its diagram view. */
export const ChatCodeBlock = MermaidCodeBlock.extend({
  marks: CODE_LINE_MARK,
  addExtensions: () => [ChatCodeLine],
  parseMarkdown: (token, helpers) => {
    const block = FencedCodeBlock.config.parseMarkdown!(token, helpers)
    if (Array.isArray(block) || !('type' in block) || block.attrs?.language === 'mermaid') return block
    return { ...block, content: linedText(token.text ?? '') }
  },
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), chatCodeHighlighting()]
  },
  addNodeView() {
    const diagram = this.parent!()!
    const code = ReactNodeViewRenderer(ChatCodeBlockView, {
      className: 'chat-code-block',
      contentDOMElementTag: 'span',
      update: ({ newNode, updateProps }) => {
        if (newNode.attrs.language === 'mermaid') return false
        updateProps()
        return true
      },
    })
    return (props) => props.node.attrs.language === 'mermaid' ? diagram(props) : code(props)
  },
})
