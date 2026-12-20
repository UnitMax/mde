import { Node, mergeAttributes } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react'
import { ReplyImage } from './ChatImages'

/** A line of more pictures than this shows this many, the last with "+N" for the rest. */
export const IMAGE_ROW_LIMIT = 4

interface MarkdownImageToken {
  href?: unknown
  text?: unknown
}

/** The pictures of a paragraph that holds nothing else but space, or null when it holds anything else. */
function imageOnlyCount(paragraph: ProseMirrorNode): number | null {
  let images = 0
  let other = false
  paragraph.forEach((child) => {
    if (child.type.name === 'chatImage') images += 1
    else if (child.type.name === 'hardBreak' || (child.isText && !child.text?.trim())) return
    else other = true
  })
  return other || images === 0 ? null : images
}

const rowKey = new PluginKey('chatImageRows')

/** Marks a paragraph that holds only pictures, so they are laid out side by side, or one alone at full width. */
function rowDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== 'paragraph') return true
    const count = imageOnlyCount(node)
    if (count !== null) {
      decorations.push(Decoration.node(pos, pos + node.nodeSize, {
        class: count === 1 ? 'chat-image-single' : 'chat-image-row',
        'data-count': String(Math.min(count, IMAGE_ROW_LIMIT)),
      }))
    }
    return false
  })
  return DecorationSet.create(doc, decorations)
}

function ChatImageView({ node, editor, getPos }: ReactNodeViewProps): JSX.Element {
  const src = String(node.attrs.src ?? '')
  const alt = String(node.attrs.alt ?? '')
  // Past the limit of a line of pictures, the rest are folded behind the last one shown.
  let more = 0
  let hidden = false
  const pos = typeof getPos === 'function' ? getPos() : undefined
  if (typeof pos === 'number') {
    const $pos = editor.state.doc.resolve(pos)
    const parent = $pos.parent
    const count = parent.type.name === 'paragraph' ? imageOnlyCount(parent) : null
    if (count !== null && count > IMAGE_ROW_LIMIT) {
      let index = 0
      parent.forEach((child, offset) => {
        if (child.type.name === 'chatImage' && $pos.start() + offset < pos) index += 1
      })
      hidden = index >= IMAGE_ROW_LIMIT
      if (index === IMAGE_ROW_LIMIT - 1) more = count - IMAGE_ROW_LIMIT
    }
  }
  return (
    <NodeViewWrapper as="span" className="chat-image" data-hidden={hidden || undefined}>
      {!hidden && <ReplyImage src={src} alt={alt} more={more} />}
    </NodeViewWrapper>
  )
}

/**
 * `![alt](src)` in a read-only reply. The Markdown parser otherwise keeps only the alt text. The picture is drawn by
 * `ReplyImage`: a file of the thread's folder as a card, a web address as a card that offers the system browser.
 */
export const ChatImage = Node.create({
  name: 'chatImage',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,

  addAttributes() {
    return { src: { default: '' }, alt: { default: '' } }
  },

  parseHTML() {
    return [{ tag: 'span[data-chat-image]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-chat-image': '' })]
  },

  addNodeView() {
    return ReactNodeViewRenderer(ChatImageView, { as: 'span', className: 'chat-image-view' })
  },

  markdownTokenName: 'image',

  parseMarkdown: (token: MarkdownImageToken) => ({
    type: 'chatImage',
    attrs: { src: typeof token.href === 'string' ? token.href : '', alt: typeof token.text === 'string' ? token.text : '' },
  }),

  renderMarkdown: (node: { attrs?: Record<string, unknown> }) => `![${String(node.attrs?.alt ?? '')}](${String(node.attrs?.src ?? '')})`,

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: rowKey,
        state: {
          init: (_config, state) => rowDecorations(state.doc),
          apply: (tr, value) => (tr.docChanged ? rowDecorations(tr.doc) : value),
        },
        props: {
          decorations: (state) => rowKey.getState(state) as DecorationSet,
        },
      }),
    ]
  },
})
