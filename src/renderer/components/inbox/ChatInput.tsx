import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { ClipboardPaste, Copy, Scissors, TextSelect } from 'lucide-react'
import { selectAll, standardKeymap, history, historyKeymap } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { commonmarkLanguage, deleteMarkupBackward, insertNewlineContinueMarkupCommand } from '@codemirror/lang-markdown'
import { Annotation, Compartment, EditorState, Prec, StateEffect, StateField, Transaction } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, keymap, placeholder as editorPlaceholder, type DecorationSet } from '@codemirror/view'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { PasteEditor } from './PastedText'
import { closePaste, insertPaste, openedPaste, openPaste, pasteChips, writePaste } from './paste-chips'
import { quoteLines } from '@/lib/chat-quote'
import { cleanPromptText } from '@shared/prompt-text'
import { maskPastedTexts } from '@shared/pasted-text'
import { terminalReferenceTokens } from '@shared/terminal-references'
import { terminalIconElement } from '@/terminal/reference-drag'
import { drawLiveWords, liveWords, liveWordsElement, spacedWords } from '@/voice/live-words'

const externalChange = Annotation.define<boolean>()
const continueList = insertNewlineContinueMarkupCommand({ nonTightLists: false })

class Bullet extends WidgetType {
  override eq(): boolean { return true }

  toDOM(): HTMLElement {
    const bullet = document.createElement('span')
    bullet.className = 'chat-input-bullet'
    bullet.textContent = '•'
    bullet.setAttribute('aria-hidden', 'true')
    return bullet
  }
}

/** Decorate only real Markdown list markers; code, HTML and other text stay literal. */
function bullets(state: EditorState): DecorationSet {
  const ranges: ReturnType<Decoration['range']>[] = []
  syntaxTree(state).iterate({
    enter: ({ name, from, to, node }) => {
      if (name !== 'ListMark' || node.parent?.parent?.name !== 'BulletList') return
      const line = state.doc.lineAt(from)
      ranges.push(Decoration.line({ class: 'chat-input-list-line' }).range(line.from))
      ranges.push(Decoration.replace({ widget: new Bullet() }).range(from, to))
    },
  })
  return Decoration.set(ranges, true)
}

const bulletField = StateField.define<DecorationSet>({
  create: bullets,
  update: (value, transaction) => transaction.docChanged || syntaxTree(transaction.startState) !== syntaxTree(transaction.state) ? bullets(transaction.state) : value,
  provide: (field) => [
    EditorView.decorations.from(field),
    EditorView.atomicRanges.of((view) => view.state.field(field)),
  ],
})

/** Quoted lines (`> ` before the text): a bar beside the line, and the mark itself set back. Code fences are left alone. */
function quotes(state: EditorState): DecorationSet {
  const ranges: ReturnType<Decoration['range']>[] = []
  for (const line of quoteLines(state.doc.toString())) {
    ranges.push(Decoration.line({ class: 'chat-input-quote-line' }).range(line.from))
    if (line.markEnd > line.from) ranges.push(Decoration.mark({ class: 'chat-input-quote-mark' }).range(line.from, line.markEnd))
  }
  return Decoration.set(ranges, true)
}

const quoteField = StateField.define<DecorationSet>({
  create: quotes,
  update: (value, transaction) => (transaction.docChanged ? quotes(transaction.state) : value),
  provide: (field) => EditorView.decorations.from(field),
})

/** A terminal the message points at (`[terminal:<ref> "<title>"]`), shown as a chip with the pane's title. */
class TerminalChip extends WidgetType {
  constructor(readonly title: string) { super() }

  override eq(other: TerminalChip): boolean { return other.title === this.title }

  toDOM(): HTMLElement {
    const chip = document.createElement('span')
    chip.className = 'chat-input-terminal'
    chip.dataset.testid = 'chat-input-terminal'
    chip.title = 'The agent can read this terminal through the MDE MCP'
    chip.append(terminalIconElement('chat-input-terminal-icon'), this.title)
    return chip
  }

  override ignoreEvent(): boolean { return false }
}

function terminalChips(state: EditorState): DecorationSet {
  const tokens = terminalReferenceTokens(maskPastedTexts(state.doc.toString()))
  return tokens.length
    ? Decoration.set(tokens.map((token) => Decoration.replace({ widget: new TerminalChip(token.title) }).range(token.start, token.end)), true)
    : Decoration.none
}

const terminalField = StateField.define<DecorationSet>({
  create: terminalChips,
  update: (value, transaction) => (transaction.docChanged ? terminalChips(transaction.state) : value),
  provide: (field) => [
    EditorView.decorations.from(field),
    // One piece: the caret steps over it, and Backspace takes all of it.
    EditorView.atomicRanges.of((view) => view.state.field(field)),
  ],
})

/** Asks the command mark to be worked out again for text that did not change, when the commands did. */
const refreshCommandToken = StateEffect.define<null>()

/** The name of a command the message starts with, marked so that the text can be seen to be a command. */
function commandMarks(state: EditorState, token: ChatInputProps['commandToken']): DecorationSet {
  const range = token?.(state.doc.toString())
  if (!range || range.to <= range.from || range.to > state.doc.length) return Decoration.none
  return Decoration.set([Decoration.mark({ class: 'chat-input-command' }).range(range.from, range.to)])
}

/** Asks the file marks to be worked out again for text that did not change, when what is known of the files did. */
const refreshFileMarks = StateEffect.define<null>()

/** The files and folders the message names, marked so that the text can be seen to attach them. */
function fileMarks(state: EditorState, ranges: ChatInputProps['mentionRanges']): DecorationSet {
  const found = (ranges?.(state.doc.toString()) ?? []).filter((range) => range.to > range.from && range.to <= state.doc.length)
  return found.length ? Decoration.set(found.map((range) => Decoration.mark({ class: 'chat-input-file' }).range(range.from, range.to)), true) : Decoration.none
}

/** Asks the skill marks to be worked out again for text that did not change, when the skills did. */
const refreshSkillMarks = StateEffect.define<null>()

/** The `$skill` names the message invokes, marked so that they can be told from text that only looks like one (`$HOME`). */
function skillMarks(state: EditorState, ranges: ChatInputProps['skillRanges']): DecorationSet {
  const found = (ranges?.(state.doc.toString()) ?? []).filter((range) => range.to > range.from && range.to <= state.doc.length)
  return found.length ? Decoration.set(found.map((range) => Decoration.mark({ class: 'chat-input-skill' }).range(range.from, range.to)), true) : Decoration.none
}

/** Live words from a dictation: settled, and the end the model may still change. */
export interface DictationPreview {
  committed: string
  tentative: string
}

const setDictation = StateEffect.define<DictationPreview | null>()

/**
 * The words being dictated, drawn where they will be inserted: at the caret, after a space when the text before
 * needs one.
 */
class DictationWidget extends WidgetType {
  constructor(readonly committed: string, readonly tentative: string, readonly lead: boolean) {
    super()
  }

  override eq(other: DictationWidget): boolean {
    return other.committed === this.committed && other.tentative === this.tentative && other.lead === this.lead
  }

  toDOM(): HTMLElement {
    const element = liveWordsElement()
    this.updateDOM(element)
    return element
  }

  override updateDOM(element: HTMLElement): boolean {
    drawLiveWords(element, this.committed, this.tentative, this.lead)
    return true
  }

  override ignoreEvent(): boolean {
    return false
  }
}

function dictationMark(state: EditorState, preview: DictationPreview | null): DecorationSet {
  if (!preview || !(preview.committed + preview.tentative).trim()) return Decoration.none
  const at = state.selection.main.head
  const before = at > 0 ? state.doc.sliceString(at - 1, at) : ''
  const widget = new DictationWidget(...liveWords(preview, before))
  return Decoration.set([Decoration.widget({ widget, side: 1 }).range(at)])
}

const dictationField = StateField.define<{ preview: DictationPreview | null; marks: DecorationSet }>({
  create: () => ({ preview: null, marks: Decoration.none }),
  update: (value, transaction) => {
    let preview = value.preview
    for (const effect of transaction.effects) if (effect.is(setDictation)) preview = effect.value
    if (preview === value.preview && !transaction.docChanged && !transaction.selection) return value
    return { preview, marks: dictationMark(transaction.state, preview) }
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.marks),
})

const inputTheme = EditorView.theme({
  '&': { color: 'var(--color-fg)', fontSize: '14px', backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { maxHeight: '240px', fontFamily: 'inherit', lineHeight: '1.625' },
  '.cm-content': { minHeight: '4.5rem', padding: '12px 16px 0', caretColor: 'var(--color-fg)', userSelect: 'text' },
  '.cm-line': { padding: '0' },
  '.cm-line.chat-input-list-line': { paddingLeft: '1.25em', textIndent: '-1.25em' },
  '.chat-input-bullet': { display: 'inline-block', width: '1em', textAlign: 'center', textIndent: '0' },
  '.cm-line.chat-input-quote-line': {
    paddingLeft: '10px',
    color: 'var(--color-fg-muted)',
    borderLeft: '2px solid color-mix(in srgb, var(--color-accent) 60%, transparent)',
  },
  '.chat-input-quote-mark': { color: 'var(--color-fg-subtle)' },
  '.chat-input-file': {
    color: 'var(--color-accent)',
    backgroundColor: 'color-mix(in srgb, var(--color-accent) 15%, transparent)',
    borderRadius: '4px',
  },
  '.chat-input-skill': {
    color: 'var(--color-accent)',
    backgroundColor: 'color-mix(in srgb, var(--color-accent) 15%, transparent)',
    borderRadius: '4px',
  },
  '.chat-input-command': {
    color: 'var(--color-accent)',
    fontWeight: '500',
    backgroundColor: 'color-mix(in srgb, var(--color-accent) 15%, transparent)',
    borderRadius: '4px',
  },
  // Inline, not CodeMirror's inline-block: a placeholder that wraps (a long suggestion) would otherwise be one block
  // several lines tall, and the caret in front of it is drawn as tall as that block.
  '.cm-placeholder': { color: 'var(--color-fg-subtle)', display: 'inline' },
  // A key cap the size of a small button, as it is one: a click takes the suggestion as Tab does.
  '.chat-input-suggestion-key': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    marginLeft: '8px',
    padding: '0 6px',
    height: '20px',
    border: '1px solid var(--color-line-strong)',
    borderBottomWidth: '2px',
    borderRadius: '5px',
    backgroundColor: 'var(--color-elevated)',
    font: 'inherit',
    fontSize: '11px',
    lineHeight: '1',
    verticalAlign: '1px',
    color: 'var(--color-fg-muted)',
    cursor: 'pointer',
    pointerEvents: 'auto',
    userSelect: 'none',
    transition: 'background-color 120ms, color 120ms',
  },
  '.chat-input-suggestion-key:hover': { backgroundColor: 'var(--color-hover)', color: 'var(--color-fg)' },
  '.chat-input-suggestion-key svg': { width: '11px', height: '11px' },
  '.cm-selectionBackground': { backgroundColor: 'var(--color-active)' },
  '.chat-input-terminal': {
    display: 'inline-flex',
    alignItems: 'baseline',
    gap: '5px',
    margin: '0 1px',
    padding: '0 6px',
    border: '1px solid color-mix(in srgb, var(--color-accent) 40%, transparent)',
    borderRadius: '5px',
    backgroundColor: 'color-mix(in srgb, var(--color-accent) 12%, transparent)',
    color: 'var(--color-fg)',
    fontSize: '12.5px',
    lineHeight: '1.5',
    whiteSpace: 'nowrap',
    cursor: 'default',
  },
  '.chat-input-terminal-icon': { width: '12px', height: '12px', flexShrink: '0', alignSelf: 'center', color: 'var(--color-accent)' },
})

function inBulletList(state: EditorState): boolean {
  let node = syntaxTree(state).resolveInner(state.selection.main.head, -1)
  while (node.parent) {
    if (node.name === 'BulletList') return true
    node = node.parent
  }
  return false
}

const SVG = 'http://www.w3.org/2000/svg'

/** Lucide's "arrow-right-to-line", the sign on a Tab key. */
function tabIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  for (const d of ['M17 12H3', 'm11 18 6-6-6-6', 'M21 5v14']) {
    const path = document.createElementNS(SVG, 'path')
    path.setAttribute('d', d)
    svg.append(path)
  }
  return svg
}

/**
 * The suggested message as the empty box shows it: the text, then the key that takes it. The key is a button
 * too: a click takes the suggestion as Tab does, and the caret stays in the box.
 */
function suggestionElement(text: string, onTake: () => void): HTMLElement {
  const element = document.createElement('span')
  element.dataset.testid = 'chat-suggestion'
  element.append(text)
  const key = document.createElement('button')
  key.type = 'button'
  key.tabIndex = -1
  key.className = 'chat-input-suggestion-key'
  key.dataset.testid = 'chat-suggestion-take'
  key.title = 'Use this message (Tab)'
  key.setAttribute('aria-label', 'Use the suggested message')
  key.append(tabIcon(), 'Tab')
  // The editor would take the press as a click into its text; the key keeps it for itself.
  key.addEventListener('mousedown', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })
  key.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    onTake()
  })
  element.append(key)
  return element
}

/** The suggestion as CodeMirror's placeholder: built for each time it is drawn. */
function suggestionPlaceholder(text: string, onTake: () => void): () => HTMLElement {
  return () => suggestionElement(text, onTake)
}

export interface ChatInputHandle {
  focus: (caret?: number) => void
  insertNewline: () => void
  /** Whether any text in the box is selected. */
  hasSelection: () => boolean
  /** Where the caret is in the text, or null with no box. */
  caret: () => number | null
  /**
   * Puts text in as one word, where the point is (a drop) or else at the caret, with a space on either side when
   * the text around it needs one, and gives the box the focus. False when the box takes no text now.
   */
  insertWord: (text: string, point?: { x: number; y: number }) => boolean
}

interface ChatInputProps {
  /** The box's accessible name; "Message" unless given. */
  label?: string
  testId?: string
  value: string
  disabled: boolean
  placeholder: string
  /**
   * The next message suggested for the empty box: shown instead of the placeholder, as ghost text with a Tab key
   * hint. Taking it is the page's (the key goes to `onKeyDown`).
   */
  suggestion?: string | null
  /** The suggestion's key was clicked: take it, as Tab would. */
  onTakeSuggestion?: () => void
  /** Words being dictated, shown at the caret until they are inserted. */
  dictation?: DictationPreview | null
  autoFocus: boolean
  controls?: string
  activeDescendant?: string
  onChange: (text: string, caret: number) => void
  onSelect: (text: string, caret: number) => void
  onKeyDown: (event: KeyboardEvent) => void
  onPaste: (event: ClipboardEvent) => void
  /** The most text the box takes from typing, pasting or dropping; an edit that would go past it is refused. */
  maxLength?: number
  /** An edit was refused for going past `maxLength`. */
  onTooLong?: () => void
  /**
   * Where the text starts with the name of a command, if it does. That part is shown as a command. The
   * function is read as the text changes, and again when a different one is given.
   */
  commandToken?: (text: string) => { from: number; to: number } | null
  /** The parts of the text that name a file or folder of the project; they are marked. Read like `commandToken`. */
  mentionRanges?: (text: string) => { from: number; to: number }[]
  /** The `$skill` names the message invokes; they are marked. Read like `commandToken`. */
  skillRanges?: (text: string) => { from: number; to: number }[]
}

/** Markdown remains plain text, with bullet markers displayed as bullets while editing. */
export const ChatInput = forwardRef<ChatInputHandle, ChatInputProps>(function ChatInput(props, ref): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const latest = useRef(props)
  latest.current = props
  const config = useRef(new Compartment())
  // What was selected when the menu opened, which decides which of its items can be used.
  const [selected, setSelected] = useState(false)
  // Paste waits for the menu to close: the editor has to have the focus when the clipboard arrives.
  const pasteAfterClose = useRef(false)
  // The text of the paste whose chip is open.
  const [opened, setOpened] = useState<string | null>(null)

  useLayoutEffect(() => {
    const view = new EditorView({
      parent: hostRef.current!,
      state: EditorState.create({
        doc: latest.current.value,
        extensions: [
          commonmarkLanguage,
          pasteChips,
          bulletField,
          quoteField,
          terminalField,
          StateField.define<DecorationSet>({
            create: (state) => commandMarks(state, latest.current.commandToken),
            update: (value, transaction) =>
              transaction.docChanged || transaction.effects.some((effect) => effect.is(refreshCommandToken))
                ? commandMarks(transaction.state, latest.current.commandToken)
                : value,
            provide: (field) => EditorView.decorations.from(field),
          }),
          StateField.define<DecorationSet>({
            create: (state) => fileMarks(state, latest.current.mentionRanges),
            update: (value, transaction) =>
              transaction.docChanged || transaction.effects.some((effect) => effect.is(refreshFileMarks))
                ? fileMarks(transaction.state, latest.current.mentionRanges)
                : value,
            provide: (field) => EditorView.decorations.from(field),
          }),
          StateField.define<DecorationSet>({
            create: (state) => skillMarks(state, latest.current.skillRanges),
            update: (value, transaction) =>
              transaction.docChanged || transaction.effects.some((effect) => effect.is(refreshSkillMarks))
                ? skillMarks(transaction.state, latest.current.skillRanges)
                : value,
            provide: (field) => EditorView.decorations.from(field),
          }),
          dictationField,
          history(),
          // What is dropped in is cleaned as the paste handler below cleans what is pasted.
          EditorView.clipboardInputFilter.of((text) => cleanPromptText(text)),
          // Text that would make the message longer than it may be is refused whole, not cut.
          EditorState.transactionFilter.of((transaction) => {
            const limit = latest.current.maxLength
            if (limit === undefined || !transaction.docChanged || !transaction.isUserEvent('input')) return transaction
            if (transaction.newDoc.length <= limit || transaction.newDoc.length <= transaction.startState.doc.length) return transaction
            queueMicrotask(() => latest.current.onTooLong?.())
            return []
          }),
          keymap.of([{ key: 'Backspace', run: deleteMarkupBackward }, ...standardKeymap.filter((binding) => binding.key !== 'Enter'), ...historyKeymap]),
          EditorView.lineWrapping,
          inputTheme,
          config.current.of([]),
          Prec.highest(EditorView.domEventHandlers({
            keydown: (event) => {
              if (latest.current.disabled) return false
              if (event.key === 'Escape' && viewRef.current && openedPaste(viewRef.current.state)) {
                event.preventDefault()
                event.stopPropagation()
                closePaste(viewRef.current)
                return true
              }
              latest.current.onKeyDown(event)
              return event.defaultPrevented
            },
            paste: (event, editor) => {
              if (latest.current.disabled) return true
              latest.current.onPaste(event)
              if (event.defaultPrevented) return true
              if (!event.clipboardData) return false
              // Ignore text/html even when the clipboard supplies it alongside plain text. Terminal output (CI logs)
              // brings colour codes and other control characters, which a message must not hold.
              const pasted = cleanPromptText(event.clipboardData.getData('text/plain')).replace(/\r\n?/g, '\n')
              insertPaste(editor, pasted)
              return true
            },
          })),
          EditorView.updateListener.of((update) => {
            setOpened(openedPaste(update.state)?.content ?? null)
            if (update.transactions.some((transaction) => transaction.annotation(externalChange))) return
            const selection = update.state.selection.main
            const caret = selection.empty ? selection.head : -1
            if (update.docChanged) latest.current.onChange(update.state.doc.toString(), caret)
            else if (update.selectionSet) latest.current.onSelect(update.state.doc.toString(), caret)
          }),
        ],
      }),
    })
    viewRef.current = view
    return () => { view.destroy(); viewRef.current = null }
  }, [])

  const dictating = !!props.dictation && !!(props.dictation.committed + props.dictation.tentative).trim()
  useLayoutEffect(() => {
    const view = viewRef.current!
    const attributes: Record<string, string> = {
      'aria-label': props.label ?? 'Message',
      'aria-multiline': 'true',
      'aria-disabled': String(props.disabled),
      spellcheck: 'false',
    }
    if (props.controls) attributes['aria-controls'] = props.controls
    if (props.activeDescendant) attributes['aria-activedescendant'] = props.activeDescendant
    view.dispatch({ effects: config.current.reconfigure([
      EditorState.readOnly.of(props.disabled),
      EditorView.editable.of(!props.disabled),
      EditorView.contentAttributes.of(attributes),
      // A function, so CodeMirror builds the suggestion afresh instead of copying it: a copy would lose the key's listeners.
      // While words are dictated into an empty box, they take the placeholder's place.
      ...(dictating ? [] : [editorPlaceholder(props.suggestion ? suggestionPlaceholder(props.suggestion, () => latest.current.onTakeSuggestion?.()) : props.placeholder)]),
    ]) })
  }, [props.label, props.disabled, props.placeholder, props.suggestion, props.controls, props.activeDescendant, dictating])

  useLayoutEffect(() => {
    viewRef.current?.dispatch({ effects: setDictation.of(props.dictation ?? null) })
  }, [props.dictation])

  useLayoutEffect(() => {
    viewRef.current?.dispatch({ effects: refreshCommandToken.of(null) })
  }, [props.commandToken])

  useLayoutEffect(() => {
    viewRef.current?.dispatch({ effects: refreshFileMarks.of(null) })
  }, [props.mentionRanges])

  useLayoutEffect(() => {
    viewRef.current?.dispatch({ effects: refreshSkillMarks.of(null) })
  }, [props.skillRanges])

  useLayoutEffect(() => {
    const view = viewRef.current!
    if (props.value === view.state.doc.toString()) return
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: props.value },
      selection: { anchor: Math.min(view.state.selection.main.head, props.value.length) },
      annotations: [externalChange.of(true), Transaction.addToHistory.of(false)],
    })
  }, [props.value])

  useEffect(() => {
    if (props.autoFocus && !props.disabled) viewRef.current?.focus()
  }, [props.autoFocus, props.disabled])

  useImperativeHandle(ref, () => ({
    focus: (caret) => {
      const view = viewRef.current
      if (!view || view.state.readOnly) return
      if (caret !== undefined) view.dispatch({ selection: { anchor: Math.min(caret, view.state.doc.length) }, scrollIntoView: true })
      view.focus()
    },
    insertNewline: () => {
      const view = viewRef.current
      if (!view || view.state.readOnly) return
      if (inBulletList(view.state) && continueList(view)) return
      view.dispatch(view.state.replaceSelection('\n'), { scrollIntoView: true, userEvent: 'input' })
    },
    hasSelection: () => viewRef.current?.state.selection.ranges.some((range) => !range.empty) ?? false,
    caret: () => viewRef.current?.state.selection.main.head ?? null,
    insertWord: (text, point) => {
      const view = viewRef.current
      if (!view || view.state.readOnly) return false
      let dropped: number | null = null
      try {
        dropped = point ? view.posAtCoords(point) : null
      } catch {
        // Not laid out (a hidden box): the caret's place is used.
      }
      const at = dropped ?? view.state.selection.main.head
      const doc = view.state.doc
      const before = at > 0 ? doc.sliceString(at - 1, at) : ''
      const after = doc.sliceString(at, at + 1)
      const insert = spacedWords(text, before, after)
      const limit = latest.current.maxLength
      if (limit !== undefined && doc.length + insert.length > limit) {
        latest.current.onTooLong?.()
        return false
      }
      view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, scrollIntoView: true, userEvent: 'input.drop' })
      view.focus()
      return true
    },
  }), [])

  const selectedText = (): string => {
    const view = viewRef.current
    if (!view) return ''
    const { from, to } = view.state.selection.main
    return view.state.sliceDoc(from, to)
  }
  // The page may not write the clipboard itself; the main process does. A failure leaves the clipboard as it was.
  const copyToClipboard = (text: string): Promise<boolean> =>
    window.api.clipboard.writeText(text).then(
      () => true,
      () => false,
    )

  const closeOpened = (remove = false): void => {
    const view = viewRef.current
    if (!view) return
    closePaste(view, remove)
    view.focus()
  }

  return (
    <>
    {opened !== null && (
      <PasteEditor
        content={opened}
        disabled={props.disabled}
        onChange={(content) => { if (viewRef.current) writePaste(viewRef.current, cleanPromptText(content)) }}
        onKeepAsText={() => {
          if (!viewRef.current) return
          writePaste(viewRef.current, opened, true)
          viewRef.current.focus()
        }}
        onRemove={() => closeOpened(true)}
        onClose={() => closeOpened()}
        onLeave={() => viewRef.current?.dispatch({ effects: openPaste.of(null) })}
      />
    )}
    <ContextMenu>
      <ContextMenuTrigger asChild onContextMenuCapture={() => setSelected(selectedText() !== '')}>
        <div ref={hostRef} data-testid={props.testId ?? 'chat-input'} />
      </ContextMenuTrigger>
      <ContextMenuContent
        data-testid="chat-input-menu"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          viewRef.current?.focus()
          if (pasteAfterClose.current) {
            pasteAfterClose.current = false
            void window.api.clipboard.paste().catch(() => undefined)
          }
        }}
      >
        <ContextMenuItem
          data-testid="chat-input-menu-cut"
          disabled={props.disabled || !selected}
          onSelect={() => {
            const view = viewRef.current
            const text = selectedText()
            if (!view || !text) return
            // The text is removed only once it is safely on the clipboard.
            void copyToClipboard(text).then((copied) => {
              if (!copied) return
              const { from, to } = view.state.selection.main
              if (view.state.sliceDoc(from, to) === text) view.dispatch({ changes: { from, to, insert: '' }, userEvent: 'delete.cut', scrollIntoView: true })
            })
          }}
        >
          <Scissors aria-hidden />
          Cut
        </ContextMenuItem>
        <ContextMenuItem
          data-testid="chat-input-menu-copy"
          disabled={!selected}
          onSelect={() => {
            const text = selectedText()
            if (text) void copyToClipboard(text)
          }}
        >
          <Copy aria-hidden />
          Copy
        </ContextMenuItem>
        <ContextMenuItem
          data-testid="chat-input-menu-paste"
          disabled={props.disabled}
          onSelect={() => {
            pasteAfterClose.current = true
          }}
        >
          <ClipboardPaste aria-hidden />
          Paste
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          data-testid="chat-input-menu-select-all"
          onSelect={() => {
            const view = viewRef.current
            if (view) selectAll(view)
          }}
        >
          <TextSelect aria-hidden />
          Select all
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
    </>
  )
})
