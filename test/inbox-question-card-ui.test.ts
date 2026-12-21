// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatForm, ChatFormValue } from '@shared/types'
import { QuestionCard, questionShortcut } from '../src/renderer/components/inbox/ChatQuestionCard'
import { useWorkspace } from '../src/renderer/store/workspace'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const form: ChatForm = {
  id: 'frm_1', title: 'Questions', unsupported: false,
  fields: [
    { key: 'q0', type: 'string', title: 'Format', description: 'Which format?', required: false, custom: true, options: [
      { value: 'Markdown', label: 'Markdown (Recommended)', description: 'Readable' },
      { value: 'JSON', label: 'JSON' },
    ] },
    { key: 'q1', type: 'multiselect', title: 'Include', description: 'What else?', required: false, custom: true, options: [
      { value: 'Tools', label: 'Tools' },
      { value: 'Reasoning', label: 'Reasoning' },
    ] },
    { key: 'q2', type: 'string', title: 'Location', description: 'Where?', required: false, custom: true, options: [
      { value: 'Ask', label: 'Ask' },
      { value: 'Downloads', label: 'Downloads' },
    ] },
  ],
}

const question = (index: number): HTMLElement => container.querySelector<HTMLElement>(`[data-question="${index}"]`)!
const state = (index: number): string | null => question(index).getAttribute('data-state')
const click = async (element: Element): Promise<void> => act(async () => (element as HTMLElement).click())
/** A key pressed on `target`, with Ctrl unless `plain`; says whether the card took it. */
const press = async (target: Element, key: string, plain = false): Promise<boolean> => {
  const event = new KeyboardEvent('keydown', { key, code: key === 'Enter' ? 'Enter' : `Digit${key}`, ctrlKey: !plain, bubbles: true, cancelable: true })
  await act(async () => { target.dispatchEvent(event) })
  return event.defaultPrevented
}
const type = async (input: HTMLInputElement, value: string): Promise<void> => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
const send = (): HTMLButtonElement => container.querySelector<HTMLButtonElement>('button[type="submit"]')!

describe('question card', () => {
  const render = async (shown: ChatForm = form) => {
    const onReply = vi.fn(async (_answer: Record<string, ChatFormValue>) => undefined)
    await act(async () => root.render(createElement(QuestionCard, { form: shown, onReply })))
    return onReply
  }

  it('stacks the questions, opens the first, and moves on when one choice is picked', async () => {
    await render()
    expect([state(0), state(1), state(2)]).toEqual(['open', 'waiting', 'waiting'])
    expect(container.textContent).toContain('3 questions')
    expect(container.textContent).toContain('0 of 3 answered')
    // "(Recommended)" becomes a tag beside the label.
    const markdown = container.querySelector('[data-testid="chat-option-Markdown"]')!
    expect(markdown.textContent).toContain('Recommended')
    expect(markdown.textContent).not.toContain('(Recommended)')
    await click(markdown)
    expect([state(0), state(1)]).toEqual(['answered', 'open'])
    expect(question(0).textContent).toContain('Markdown')
    expect(question(0).textContent).toContain('Change')
    expect(container.textContent).toContain('1 of 3 answered')
  })

  it('keeps a multi-select question open until Next, and adds what was typed', async () => {
    const onReply = await render()
    await click(container.querySelector('[data-testid="chat-option-JSON"]')!)
    await click(container.querySelector('[data-testid="chat-option-Tools"]')!)
    expect(state(1)).toBe('open')
    await type(question(1).querySelector('input')!, 'Diffs')
    await click(container.querySelector('[data-testid="chat-question-next"]')!)
    expect([state(1), state(2)]).toEqual(['answered', 'open'])
    expect(question(1).textContent).toContain('Tools, “Diffs”')
    await click(container.querySelector('[data-testid="chat-option-Ask"]')!)
    expect(state(2)).toBe('answered')
    await click(send())
    expect(onReply).toHaveBeenCalledWith({ q0: 'JSON', q1: ['Tools', 'Diffs'], q2: 'Ask' })
  })

  it('reopens an answered question with Change, and a typed answer that reads like an option stays typed', async () => {
    const onReply = await render()
    await click(container.querySelector('[data-testid="chat-option-Markdown"]')!)
    await click(question(0).querySelector('button')!)
    expect(state(0)).toBe('open')
    await type(question(0).querySelector('input')!, 'JSON')
    expect(question(0).querySelector('[data-testid="chat-option-JSON"]')!.getAttribute('aria-checked')).toBe('false')
    expect(question(0).querySelector('[data-testid="chat-option-Markdown"]')!.getAttribute('aria-checked')).toBe('false')
    await press(question(0).querySelector('input')!, 'Enter')
    expect(state(0)).toBe('answered')
    expect(question(0).textContent).toContain('“JSON”')
    expect(state(1)).toBe('open')
    await click(send())
    // Questions with options must be answered: the card says which and opens it.
    expect(onReply).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Answer “Location”.')
    expect(state(2)).toBe('open')
  })

  it('answers with Ctrl and number keys and Ctrl+Enter inside the card too, and sends once every question is answered', async () => {
    const onReply = await render()
    const first = container.querySelector('[data-testid="chat-option-Markdown"]')!
    // One set of keys: plain numbers and Enter do nothing, even inside the card.
    expect(await press(first, '2', true)).toBe(false)
    expect(await press(first, 'Enter', true)).toBe(false)
    expect(state(0)).toBe('open')
    await press(first, '2')
    expect(state(0)).toBe('answered')
    const tools = container.querySelector('[data-testid="chat-option-Tools"]')!
    await press(tools, '1')
    await press(tools, '2')
    expect(question(1).querySelectorAll('[aria-checked="true"]')).toHaveLength(2)
    await press(tools, 'Enter')
    expect(state(2)).toBe('open')
    // The key after the options goes to the line for a typed answer.
    await press(container.querySelector('[data-testid="chat-option-Ask"]')!, '3')
    expect(document.activeElement).toBe(question(2).querySelector('input'))
    await type(question(2).querySelector('input')!, 'exports/')
    // Plain Enter in a typed answer does not send the form.
    expect(await press(question(2).querySelector('input')!, 'Enter', true)).toBe(true)
    expect(onReply).not.toHaveBeenCalled()
    await press(question(2).querySelector('input')!, 'Enter')
    expect(onReply).toHaveBeenCalledWith({ q0: 'JSON', q1: ['Tools', 'Reasoning'], q2: 'exports/' })
  })

  it('picks with Ctrl+1–9 and goes on with Ctrl+Enter from the message box without taking the keyboard', async () => {
    const onReply = await render()
    const box = document.createElement('textarea')
    document.body.append(box)
    box.focus()
    const ctrl = async (key: string, target: Element = box): Promise<KeyboardEvent> => {
      const event = new KeyboardEvent('keydown', { key, code: `Digit${key}`, ctrlKey: true, bubbles: true, cancelable: true })
      await act(async () => { target.dispatchEvent(event) })
      return event
    }
    expect(container.querySelector('[data-testid="chat-question-keys"]')?.textContent).toContain('Ctrl')
    expect((await ctrl('2')).defaultPrevented).toBe(true)
    expect([state(0), state(1)]).toEqual(['answered', 'open'])
    expect(question(0).textContent).toContain('JSON')
    expect(document.activeElement).toBe(box)
    await ctrl('1')
    expect(question(1).querySelectorAll('[aria-checked="true"]')).toHaveLength(1)
    expect(document.activeElement).toBe(box)
    // The number after the options goes to the typed line.
    await ctrl('3')
    expect(document.activeElement).toBe(question(1).querySelector('input'))
    // A number with no option is left alone, and terminals keep their keys.
    expect((await ctrl('7')).defaultPrevented).toBe(false)
    const terminal = document.createElement('div')
    terminal.className = 'xterm'
    document.body.append(terminal)
    expect((await ctrl('1', terminal)).defaultPrevented).toBe(false)
    // A card hidden under a subagent's view does not answer.
    container.classList.add('hidden')
    expect((await ctrl('2')).defaultPrevented).toBe(false)
    container.classList.remove('hidden')
    // Ctrl+Enter goes on from the message box, keeping the keyboard there, and sends once all are answered.
    await act(async () => box.focus())
    const enter = async (target: Element = box): Promise<KeyboardEvent> => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })
      await act(async () => { target.dispatchEvent(event) })
      return event
    }
    expect(container.querySelector('[data-testid="chat-question-keys"]')?.textContent).toContain('Ctrl+↵next')
    expect((await enter()).defaultPrevented).toBe(true)
    expect([state(1), state(2)]).toEqual(['answered', 'open'])
    expect(document.activeElement).toBe(box)
    await ctrl('1')
    expect(state(2)).toBe('answered')
    expect(container.querySelector('[data-testid="chat-question-keys"]')?.textContent).toContain('Ctrl+↵send')
    await enter()
    expect(onReply).toHaveBeenCalledWith({ q0: 'JSON', q1: ['Tools'], q2: 'Ask' })
    box.remove()
    terminal.remove()
  })

  it('reads Ctrl+1–9 and Ctrl+Enter, and Cmd on a Mac', () => {
    const key = (init: Partial<KeyboardEvent>) => ({ key: '1', code: 'Digit1', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init })
    expect(questionShortcut(key({ ctrlKey: true }), false)).toBe(1)
    expect(questionShortcut(key({ ctrlKey: true, code: 'Numpad4', key: '4' }), false)).toBe(4)
    expect(questionShortcut(key({ ctrlKey: true, shiftKey: true, key: '!' }), false)).toBeNull()
    expect(questionShortcut(key({}), false)).toBeNull()
    expect(questionShortcut(key({ ctrlKey: true, key: '0', code: 'Digit0' }), false)).toBeNull()
    expect(questionShortcut(key({ metaKey: true }), true)).toBe(1)
    expect(questionShortcut(key({ ctrlKey: true }), true)).toBeNull()
    expect(questionShortcut(key({ ctrlKey: true, key: 'Enter', code: 'Enter' }), false)).toBe('next')
    useWorkspace.setState({ platform: { platform: 'darwin', isWindows: false } })
    expect(questionShortcut(key({ metaKey: true, key: 'Enter', code: 'NumpadEnter' }), true)).toBe('next')
    useWorkspace.setState({ platform: { platform: 'win32', isWindows: true } })
    expect(questionShortcut(key({ key: 'Enter', code: 'Enter' }), false)).toBeNull()
    expect(questionShortcut(key({ ctrlKey: true, shiftKey: true, key: 'Enter', code: 'Enter' }), false)).toBeNull()
  })

  it('shows a lone question open, with Send answer and who asked', async () => {
    const onReply = await render({
      id: 'frm_2', title: 'Questions', unsupported: false, subagent: { sessionId: 'ses_child', title: 'Scan' },
      fields: [{ key: 'q0', type: 'boolean', title: 'Archived?', required: false, custom: false, options: [] }],
    })
    expect(container.textContent).toContain('Subagent “Scan” asks')
    expect(container.querySelector('[data-testid="chat-question-progress"]')).toBeNull()
    await click(container.querySelector('[data-testid="chat-option-no"]')!)
    expect(state(0)).toBe('open')
    expect(send().textContent).toContain('Send answer')
    await click(send())
    expect(onReply).toHaveBeenCalledWith({ q0: false })
  })
})
